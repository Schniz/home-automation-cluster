import { createCaddyProxy } from "./createCaddyProxy";
import path from "path";
import {
  ComposeSpecification,
  DefinitionsService,
} from "../generated/docker-compose-spec";

const LIBRARY_ROOT = "/media/SchlezExt/library";
const CONFIGS_ROOT = "/media/SchlezExt/configs";
const library = {
  tv: path.join(LIBRARY_ROOT, "tv"),
  movies: path.join(LIBRARY_ROOT, "movies"),
  downloads: path.join(LIBRARY_ROOT, "downloads"),
  git: path.join(LIBRARY_ROOT, "git"),
  audiobooks: path.join(LIBRARY_ROOT, "audiobooks"),
  podcasts: path.join(LIBRARY_ROOT, "podcasts"),
};
function configDir(name: string) {
  return path.join(CONFIGS_ROOT, name);
}

const machines = {
  main: "192.168.31.38",
};

/** The OpenCode background service runs on the host, not in Docker. See ansible/main.yaml */
const opencodeServer = {
  port: 49374,
};

/** The T3 Code background service runs on the host, not in Docker. See ansible/tasks/t3-server.yaml */
const t3Server = {
  port: 3773,
};

/** Clevis clients bind to this port. A change here breaks existing bindings. */
const tang = {
  port: 7500,
  allowedRange: "192.168.31.0/24",
};

type ServiceHelpers = {
  config: string;
};

/** Defines a service with defaults and helpers */
function service(
  name: string,
  fn: (helpers: ServiceHelpers) => DefinitionsService
): DefinitionsService {
  const config = configDir(name);

  return {
    restart: "unless-stopped",
    ...fn({
      config,
    }),
  };
}

export default function machine1(): ComposeSpecification {
  const caddy = createCaddyProxy({ rootDomain: "home.hagever.com" });

  const services: Record<string, DefinitionsService> = {
      watchtower: service("watchtower", (helpers) => ({
        image: "nickfedor/watchtower:latest",
        container_name: "watchtower",
        environment: ["DOCKER_CONFIG=/config/docker"],
        volumes: [
          "/var/run/docker.sock:/var/run/docker.sock",
          `${helpers.config}:/config`,
        ],
        command: [
          `--cleanup`,
          `--notification-url`,
          `/config/notification_url`,
        ],
      })),
      dozzle: service("dozzle", () => ({
        container_name: "dozzle",
        image: "amir20/dozzle:latest",
        networks: ["caddy"],
        volumes: ["/var/run/docker.sock:/var/run/docker.sock"],
        labels: {
          ...caddy.usingUpstreams("system", 8080),
        },
      })),
      gitea: service("gitea", () => ({
        image: "gitea/gitea",
        container_name: "gitea",
        networks: ["caddy"],
        environment: ["PUID=1000", "PGID=1000", "TZ=Asia/Jerusalem"],
        volumes: [
          `${library.git}/gitea/conf:/etc/gitea`,
          `${library.git}/:/data`,
          `/etc/timezone:/etc/timezone:ro`,
          `/etc/localtime:/etc/localtime:ro`,
        ],
        labels: {
          ...caddy.usingUpstreams("git", 3000),
        },
        ports: ["2222:2222"],
      })),
      caddy: service("caddy", (helpers) => ({
        image: "ghcr.io/schniz/home-automation-cluster-caddy:main",
        env_file: "./caddy/environment",
        environment: {
          CADDY_INGRESS_NETWORKS: "caddy",
          CADDY_DOCKER_CADDYFILE_PATH: "/etc/caddy/Caddyfile",
        },
        container_name: "caddy",
        networks: ["caddy"],
        volumes: [
          `${helpers.config}/Caddyfile:/etc/caddy/Caddyfile:ro`,
          `${helpers.config}/data/:/data/caddy/`,
          "/var/run/docker.sock:/var/run/docker.sock",
        ],
        ports: [
          { published: 443, target: 443 },
          { published: 80, target: 80 },
        ],
        labels: {
          ...caddy.root(),
          ...caddy.subdomainDefinition("caddy", {
            request_header: `Host "localhost:2019"`,
            reverse_proxy: "http://localhost:2019",
          }),
          ...caddy.subdomainDefinition("ha", {
            reverse_proxy: `http://${machines.main}:8123`,
          }),
          ...caddy.subdomainDefinition("matter", {
            reverse_proxy: `http://${machines.main}:5580`,
          }),
          ...caddy.subdomainDefinition("media", {
            reverse_proxy: `http://${machines.main}:8096`,
          }),
          ...caddy.subdomainDefinition("esphome", {
            reverse_proxy: `http://${machines.main}:6052`,
          }),
          ...caddy.subdomainDefinition("upsnap", {
            reverse_proxy: `http://${machines.main}:8090`,
          }),
          ...caddy.subdomainDefinition("dns", {
            reverse_proxy: `http://${machines.main}:8881`,
            redir: "/ /admin",
          }),
          ...caddy.subdomainDefinition("opencode", {
            reverse_proxy: `http://${machines.main}:${opencodeServer.port}`,
          }),
          // GARM receives GitHub webhooks here. Only /webhooks/* is public,
          // so the GARM admin API stays on the host.
          ...caddy.subdomainDefinition("garm", {
            "0_handle": "/webhooks/*",
            "0_handle.reverse_proxy": `http://${machines.main}:9999`,
            "1_respond": "404",
          }),
        },
      })),

      gluetun: service("gluetun", () => ({
        image: "qmcgaw/gluetun",
        container_name: "gluetun",
        cap_add: ["NET_ADMIN"],
        devices: ["/dev/net/tun:/dev/net/tun"],
        networks: ["caddy"],
        env_file: "./gluetun/environment",
        environment: [
          "VPN_SERVICE_PROVIDER=nordvpn",
          "VPN_TYPE=openvpn",
          "SERVER_HOSTNAMES=us11709.nordvpn.com",
          "FIREWALL_INPUT_PORTS=9091,9117,9696,8191",
          "TZ=Asia/Jerusalem",
        ],
        labels: {
          ...caddy.usingUpstreams("torrent", 9091),
          ...caddy.usingUpstreams("jackett", 9117),
          ...caddy.usingUpstreams("prowlarr", 9696),
          ...caddy.usingUpstreams("flaresolverr", 8191),
        },
      })),

      transmission: service("transmission", (helpers) => ({
        container_name: "transmission",
        image: "linuxserver/transmission",
        network_mode: "service:gluetun",
        depends_on: ["gluetun"],
        environment: ["PUID=1000", "PGID=1000", "TZ=Asia/Jerusalem"],
        volumes: [
          `${library.downloads}:/downloads`,
          `${helpers.config}:/config`,
        ],
      })),

      // "cloudflare-ddns": service("cloudflare-ddns", () => ({
      //   image: "oznu/cloudflare-ddns:latest",
      //   env_file: "./cloudflare-ddns/environment",
      //   environment: ["ZONE=hagever.com", "SUBDOMAIN=v", "PROXIED=false"],
      // })),

      jackett: service("jackett", (helpers) => ({
        image: "linuxserver/jackett:latest",
        container_name: "jackett",
        network_mode: "service:gluetun",
        depends_on: ["gluetun"],
        environment: ["PUID=1000", "PGID=1000", "TZ=Asia/Jerusalem"],
        volumes: [`${helpers.config}:/config`],
      })),

      prowlarr: service("prowlarr", (helpers) => ({
        image: "lscr.io/linuxserver/prowlarr:latest",
        container_name: "prowlarr",
        network_mode: "service:gluetun",
        depends_on: ["gluetun"],
        environment: ["PUID=1000", "PGID=1000", "TZ=Asia/Jerusalem"],
        volumes: [`${helpers.config}:/config`],
      })),

      flaresolverr: service("flaresolverr", () => ({
        image: "ghcr.io/flaresolverr/flaresolverr:latest",
        container_name: "flaresolverr",
        network_mode: "service:gluetun",
        depends_on: ["gluetun"],
        environment: ["LOG_LEVEL=info", "TZ=Asia/Jerusalem"],
      })),

      browserless: service("browserless", (helpers) => ({
        image: "ghcr.io/browserless/chromium",
        shm_size: "2gb",
        networks: ["caddy"],
        labels: {
          ...caddy.usingUpstreams("browser", 3000),
        },
        env_file: "./browserless/environment",
        environment: [
          "CONCURRENT=1",
          "QUEUED=5",
          "TIMEOUT=600000",
          "PREBOOT_CHROME=false",
        ],
        volumes: [`${helpers.config}:/profiles`],
        deploy: {
          resources: {
            limits: {
              memory: "3G",
              cpus: "1",
            },
          },
        },
      })),

      sonarr: service("sonarr", (helpers) => ({
        image: "linuxserver/sonarr:latest",
        container_name: "sonarr",
        networks: ["caddy"],
        labels: {
          ...caddy.usingUpstreams("sonarr", 8989),
        },
        environment: ["PUID=1000", "PGID=1000", "TZ=Asia/Jerusalem"],
        volumes: [
          `${helpers.config}:/config`,
          `${library.tv}:/tv`,
          `${LIBRARY_ROOT}:/library_root`,
          `${library.downloads}:/downloads`,
        ],
      })),

      radarr: service("radarr", (helpers) => ({
        image: "linuxserver/radarr:latest",
        container_name: "radarr",
        networks: ["caddy"],
        labels: {
          ...caddy.usingUpstreams("radarr", 7878),
        },
        environment: ["PUID=1000", "PGID=1000", "TZ=Asia/Jerusalem"],
        volumes: [
          `${helpers.config}:/config`,
          `${library.movies}:/movies`,
          `${LIBRARY_ROOT}:/library_root`,
          `${library.downloads}:/downloads`,
        ],
      })),

      lidarr: service("lidarr", (helpers) => ({
        image: "linuxserver/lidarr:latest",
        container_name: "lidarr",
        networks: ["caddy"],
        labels: {
          ...caddy.usingUpstreams("lidarr", 8686),
        },
        environment: ["PUID=1000", "PGID=1000", "TZ=Asia/Jerusalem"],
        volumes: [
          `${helpers.config}:/config`,
          `${library.movies}:/movies`,
          `${LIBRARY_ROOT}:/library_root`,
          `${library.downloads}:/downloads`,
        ],
      })),

      bazarr: service("bazarr", (helpers) => ({
        image: "linuxserver/bazarr:latest",
        container_name: "bazarr",
        networks: ["caddy"],
        labels: {
          ...caddy.usingUpstreams("bazarr", 6767),
        },
        environment: ["PUID=1000", "PGID=1000", "TZ=Asia/Jerusalem"],
        volumes: [
          `${helpers.config}:/config`,
          `${library.movies}:/movies`,
          `${library.tv}:/tv`,
          `${LIBRARY_ROOT}:/library_root`,
        ],
      })),

      jellyfin: service("jellyfin", (helpers) => ({
        image: "linuxserver/jellyfin",
        container_name: "jellyfin",
        network_mode: "host",
        environment: ["PUID=1000", "PGID=1000", "TZ=Asia/Jerusalem"],
        volumes: [
          `${helpers.config}:/config`,
          `${library.tv}:/data/tvshows`,
          `${library.movies}:/data/movies`,
          `${LIBRARY_ROOT}:/library_root`,
        ],
      })),

      ical_http_sensor: service("ical_http_sensor", () => ({
        image: "ghcr.io/schniz/ical_http_server:main",
        container_name: "ical-http-sensor",
        environment: ["TZ=Asia/Jerusalem"],
        networks: ["caddy"],
        labels: {
          ...caddy.usingUpstreams("ical-sensor", 8080),
        },
      })),

      tailscale: service("tailscale", () => ({
        image: "tailscale/tailscale",
        privileged: true,
        container_name: "tailscale",
        hostname: "homelab.vpn.hagever.com",
        network_mode: "host",
        env_file: "./tailscale/environment",
        environment: ["TZ=Asia/Jerusalem"],
        volumes: ["/var/lib:/var/lib", "/dev/net/tun:/dev/net/tun"],
      })),

      filebrowser: service("filebrowser", (helpers) => {
        const settings = path.join(helpers.config, "settings");
        const database = path.join(helpers.config, "db");
        return {
          image: "filebrowser/filebrowser:s6",
          container_name: "filebrowser",
          networks: ["caddy"],
          environment: ["PUID=1000", "PGID=1000", "TZ=Asia/Jerusalem"],
          volumes: [
            `${settings}:/config`,
            `${database}:/database`,
            `${library.downloads}:/downloads`,
            `/media/SchlezExt:/srv`,
          ],
          labels: {
            ...caddy.usingUpstreams("files", 80),
          },
        };
      }),

      mosquitto: service("mosquitto", (helpers) => ({
        image: "eclipse-mosquitto:latest",
        container_name: "mosquitto",
        networks: ["caddy"],
        environment: ["TZ=Asia/Jerusalem"],
        volumes: [`${helpers.config}:/mosquitto`],
        ports: [
          {
            published: 1883,
            target: 1883,
          },
        ],
      })),

      "ring-mqtt": service("ring-mqtt", (helpers) => ({
        image: "tsightler/ring-mqtt",
        container_name: "ring-mqtt",
        environment: ["TZ=Asia/Jerusalem"],
        volumes: [`${helpers.config}:/data`],
        ports: [
          {
            published: 8554,
            target: 8554,
          },
        ],
      })),

      "matter-server": service("matter-server", (helpers) => ({
        image: "ghcr.io/matter-js/python-matter-server:stable",
        container_name: "matter-server",
        network_mode: "host",
        security_opt: ["apparmor:unconfined"],
        volumes: [`${helpers.config}:/data`, "/run/dbus:/run/dbus:ro"],
        command: [
          "--storage-path",
          "/data",
          "--paa-root-cert-dir",
          "/data/credentials",
          "--bluetooth-adapter",
          "0",
        ],
      })),

      homeassistant: service("homeassistant", (helpers) => ({
        container_name: "homeassistant",
        image: "ghcr.io/home-assistant/home-assistant:stable",
        environment: ["TZ=Asia/Jerusalem"],
        volumes: [
          `/media/SchlezExt/homeassistant-config:/config`,
          "/etc/localtime:/etc/localtime:ro",
          "/run/dbus:/run/dbus:ro",
          `${LIBRARY_ROOT}:/library`,
        ],
        privileged: true,
        network_mode: "host",
        restart: "unless-stopped",
      })),

      esphome: service("esphome", (helpers) => ({
        container_name: "esphome",
        image: "ghcr.io/esphome/esphome",
        volumes: [
          `${helpers.config}:/config`,
          `/etc/localtime:/etc/localtime:ro`,
        ],
        environment: [
          "TZ=Asia/Jerusalem",
          "ESPHOME_DASHBOARD_USE_PING=true",
          "ESPHOME_DASHBOARD_RELATIVE_URL=/",
          "ESPHOME_QUICKWIZARD=",
          "ESPHOME_IS_HA_ADDON=",
          "DISABLE_HA_AUTHENTICATION=",
        ],
        network_mode: "host",
        privileged: true,
        env_file: "./esphome/environment",
        restart: "unless-stopped",
      })),

      pihole: service("pihole", (helpers) => ({
        container_name: "pihole",
        image: "pihole/pihole:latest",
        ports: ["53:53/tcp", "53:53/udp", "67:67/udp", "8881:80/tcp"],
        environment: ["TZ=Asia/Jerusalem"],
        env_file: "./pihole/environment",
        volumes: [
          `${helpers.config}/etc-pihole:/etc/pihole`,
          `${helpers.config}/etc-dnsmasq.d:/etc/dnsmasq.d`,
        ],
        cap_add: ["NET_ADMIN"],
      })),

      upsnap: service("upsnap", (helpers) => ({
        image: "ghcr.io/seriousm4x/upsnap:4",
        environment: [
          "TZ=Asia/Jerusalem",
          "PUID=1000",
          "PGID=1000",
          "UPSNAP_SCAN_RANGE=192.168.31.0/24",
          "UPSNAP_PING_PRIVILEGED=true",
        ],
        network_mode: "host",
        healthcheck: {
          test: "curl -fs http://localhost:8090/api/health || exit 1",
        },
        volumes: [`${helpers.config}/data:/data`],
      })),

      audiobookshelf: service("audiobookshelf", (helpers) => ({
        image: "ghcr.io/advplyr/audiobookshelf:latest",
        container_name: "audiobookshelf",
        networks: ["caddy"],
        environment: ["PUID=1000", "PGID=1000", "TZ=Asia/Jerusalem"],
        volumes: [
          `${library.audiobooks}:/audiobooks`,
          `${library.podcasts}:/podcasts`,
          `${helpers.config}:/config`,
          `${helpers.config}/metadata:/metadata`,
        ],
        labels: {
          ...caddy.usingUpstreams("audiobooks", 80),
        },
      })),

      subgenai: service("subgenai", (helpers) => ({
        image: "mccloud/subgen:cpu",
        container_name: "subgenai",
        networks: ["caddy"],
        environment: [
          "PUID=1000",
          "PGID=1000",
          "TZ=Asia/Jerusalem",
          "LOG_LEVEL=debug",
          "PROCADDEDMEDIA=True",
          "PROCMEDIAONPLAY=False",
          "CONCURRENT_TRANSCRIPTIONS=2",
          "USE_PATH_MAPPING=False",
          "MODEL_PATH=/subgen/models",
        ],
        volumes: [
          `${helpers.config}/models:/subgen/models`,
          `${helpers.config}/subgen.env:/subgen/subgen.env:ro`,
          `${library.movies}:/movies`,
          `${library.tv}:/tv`,
          `${LIBRARY_ROOT}:/library_root`,
        ],
      })),

      "telegram-bot-api": service("telegram-bot-api", (helpers) => ({
        image: "aiogram/telegram-bot-api:latest",
        container_name: "telegram-bot-api",
        restart: "always",
        env_file: "./telegram-bot-api/environment",
        environment: ["TELEGRAM_LOCAL=true"],
        volumes: [`${helpers.config}:/var/lib/telegram-bot-api`],
        ports: ["8081:8081"],
      })),

      // Tailscale node with HTTPS on the tailnet. Host config lives at
      // /media/SchlezExt/configs/tgproxy/config.toml (see tgproxy/config.toml.example).
      tgproxy: service("tgproxy", (helpers) => ({
        image: "ghcr.io/schniz/tgproxy:latest",
        container_name: "tgproxy",
        user: "1000:1000",
        environment: {
          CONFIG_DIR: "/config",
          STATE_DIR: "/state",
        },
        volumes: [
          `${helpers.config}/config.toml:/config/config.toml:ro`,
          `${helpers.config}/state:/state`,
        ],
      })),

      hermes: service("hermes", (helpers) => ({
        image: "nousresearch/hermes-agent",
        container_name: "hermes",
        networks: ["caddy"],
        env_file: "./hermes/environment",
        volumes: [`${helpers.config}:/opt/data`],
        environment: [
          "HERMES_DASHBOARD=1",
          "PUID=1000",
          "PGID=1000",
          "API_SERVER_ENABLED=true",
          "API_SERVER_HOST=0.0.0.0",
        ],
        labels: {
          ...caddy.usingUpstreams("agent", 9119),
          ...caddy.usingUpstreams("agent2", 8642),
        },
        command: ["gateway", "run"],
      })),

      dispatcharr: service("dispatcharr", (helpers) => ({
        image: "ghcr.io/dispatcharr/dispatcharr:latest",
        container_name: "dispatcharr",
        networks: ["caddy"],
        environment: [
          "DISPATCHARR_ENV=aio",
          "REDIS_HOST=localhost",
          "CELERY_BROKER_URL=redis://localhost:6379/0",
          "DISPATCHARR_LOG_LEVEL=info",
        ],
        volumes: [`${helpers.config}:/data`],
        labels: {
          ...caddy.usingUpstreams("dispatcharr", 9191),
        },
      })),

      seerr: service("seerr", (helpers) => ({
        image: "seerr/seerr:latest",
        container_name: "seerr",
        init: true,
        networks: ["caddy"],
        environment: ["LOG_LEVEL=debug", "TZ=Asia/Jerusalem", "PORT=5055"],
        volumes: [`${helpers.config}:/app/config`],
        healthcheck: {
          test: "wget --no-verbose --tries=1 --spider http://localhost:5055/api/v1/settings/public || exit 1",
          start_period: "20s",
          timeout: "3s",
          interval: "15s",
          retries: 3,
        },
        labels: {
          ...caddy.usingUpstreams("seerr", 5055),
        },
      })),

      paltiel: service("paltiel", (helpers) => ({
        image: "ghcr.io/schniz/paltiel:main",
        container_name: "paltiel",
        environment: ["PALTIEL_CONFIG_PATH=/config/config.json"],
        volumes: [`${helpers.config}:/config`],
      })),

      krembo: service("krembo", () => ({
        image: "ghcr.io/schniz/krembo:main",
        container_name: "krembo",
        network_mode: "host",
        environment: {
          PORT: "16661",
          HTTP_HOSTNAME: "0.0.0.0",
          APPS_DIR: "/apps",
          DOCKER_SOCKET: "/var/run/docker.sock",
          TTL_IN_SECONDS: "60",
          MDNS_ENABLED: "false",
          OTEL_ENABLED: "false",
          TRUST_FORWARDED: "true",
          RUST_LOG: "info",
          TZ: "Asia/Jerusalem",
        },
        volumes: [
          `${LIBRARY_ROOT}/krembo_apps:/apps:ro`,
          "/var/run/docker.sock:/var/run/docker.sock",
        ],
        labels: {
          caddy: "*.apps.home.hagever.com",
          "caddy.tls.dns": "vercel {env.VERCEL_API_TOKEN}",
          "caddy.reverse_proxy": `http://${machines.main}:16661`,
        },
      })),
      lgtm: service("lgtm", (helpers) => ({
        image: "grafana/otel-lgtm:latest",
        container_name: "lgtm",
        networks: ["caddy"],
        read_only: true,
        tmpfs: ["/tmp:size=256m", "/etc/lgtm:size=1m"],
        environment: {
          GF_AUTH_ANONYMOUS_ENABLED: "false",
          GF_PLUGINS_PREINSTALL_AUTO_UPDATE: "false",
          GF_SERVER_ROOT_URL: "https://monitoring.home.hagever.com",
          GRAFANA_PUBLIC_URL: "https://monitoring.home.hagever.com",
          PROMETHEUS_EXTRA_ARGS: "--storage.tsdb.retention.time=2d",
          LOKI_EXTRA_ARGS:
            "-store.retention=48h -compactor.retention-enabled=true -compactor.delete-request-store=filesystem -compactor.working-directory=/data/loki/compactor -distributor.ingestion-rate-limit-mb=0.025 -distributor.ingestion-burst-size-mb=4",
          PYROSCOPE_EXTRA_ARGS:
            "-retention-period=48h -metastore.index.cleanup-interval=15m",
          ENABLE_LOGS_ALL: "true",
          LGTM_SHUTDOWN_TIMEOUT_SECONDS: "30",
        },
        stop_grace_period: "40s",
        volumes: [
          `${helpers.config}/data:/data`,
          "./monitoring/tempo-config.yaml:/otel-lgtm/tempo-config.yaml:ro",
        ],
        ports: [`${machines.main}:4317:4317`, `${machines.main}:4318:4318`],
        logging: {
          driver: "local",
          options: { "max-size": "10m", "max-file": "3" },
        },
        labels: {
          ...caddy.usingUpstreams("monitoring", 3000),
        },
      })),
      "kid-miniplayer": service("kid-miniplayer", (helpers) => ({
        image: "ghcr.io/schniz/kid-miniplayer-server:main",
        platform: "linux/amd64",
        container_name: "kid-miniplayer",
        networks: ["caddy"],
        command: [
          "--config",
          "/config/device-config.json",
          "--listen",
          "0.0.0.0:8090",
          "--cache-dir",
          "/data",
        ],
        volumes: [
          {
            type: "bind",
            source: `${helpers.config}/device-config.json`,
            target: "/config/device-config.json",
            read_only: true,
            bind: { create_host_path: false },
          },
          `${helpers.config}/data:/data`,
        ],
        labels: {
          ...caddy.usingUpstreams("kid-miniplayer", 8090),
        },
      })),

      pinchflat: service("pinchflat", (helpers) => ({
        image: "ghcr.io/kieraneglin/pinchflat:latest",
        container_name: "pinchflat",
        networks: ["caddy"],
        environment: ["TZ=Asia/Jerusalem"],
        volumes: [
          `${helpers.config}:/config`,
          `${LIBRARY_ROOT}/youtube:/downloads`,
          `${library.podcasts}:/downloads/podcasts`,
        ],
        labels: {
          ...caddy.usingUpstreams("pinchflat", 8945),
        },
      })),

      // Registered last so adding an app does not renumber the caddy labels
      // of every service above it.
      orbit: service("orbit", (helpers) => ({
        // Private package: the ghcr login in ansible needs a PAT with read:packages.
        // `edge` follows main, watchtower pulls it like the other :latest images.
        image: "ghcr.io/schniz/orbit:edge",
        container_name: "orbit",
        networks: ["caddy"],
        environment: [
          "PUID=1000",
          "PGID=1000",
          "TZ=Asia/Jerusalem",
          "ORBIT_WEB_ORIGIN=https://orbit.home.hagever.com",
          "ORBIT_RP_ID=orbit.home.hagever.com",
          "ORBIT_IOS_APP_ID=428NNXD4AF.com.schniz.orbit",
        ],
        // All state: orbit.automerge, auth.sqlite, secrets. The image fixes the owner.
        volumes: [`${helpers.config}:/config`],
        healthcheck: {
          test: ["CMD-SHELL", "curl -f http://localhost:4000/health || exit 1"],
          interval: "30s",
          timeout: "5s",
          retries: 3,
          start_period: "60s",
        },
        deploy: {
          resources: {
            limits: {
              memory: "1G",
              cpus: "1",
            },
          },
        },
        labels: {
          // Port 4000 is the sidecar (sync WebSocket, MCP). Port 3000 is the web app.
          ...caddy.usingPathUpstreams(
            "orbit",
            [{ paths: ["/sync*", "/mcp*"], port: 4000 }],
            3000
          ),
        },
      })),
      itsmine: service("itsmine", (helpers) => ({
        image: "ghcr.io/schniz/itsmine:main",
        container_name: "itsmine",
        networks: ["caddy"],
        environment: [
          "PUID=1000",
          "PGID=1000",
          "UMASK=022",
          "TZ=Asia/Jerusalem",
        ],
        volumes: [
          `${helpers.config}:/config`,
          `${helpers.config}/data:/data`,
          `${helpers.config}/state:/state`,
        ],
        labels: {
          ...caddy.usingUpstreams("itsmine", 8765),
        },
        read_only: true,
        tmpfs: ["/tmp"],
        cap_drop: ["ALL"],
        cap_add: [
          "CHOWN",
          "DAC_READ_SEARCH",
          "FOWNER",
          "SETUID",
          "SETGID",
          "SETPCAP",
        ],
        security_opt: ["no-new-privileges:true"],
      })),

      // Unlocks LUKS disks on the LAN (Clevis). See tang/README.md
      tang: service("tang", () => ({
        build: "./tang",
        image: "home-automation-cluster-tang",
        pull_policy: "build",
        container_name: "tang",
        // Host network, so socat sees the real source address. `range` rejects
        // everything outside the LAN, which includes tailnet and docker clients.
        network_mode: "host",
        command: [
          "socat",
          "-T30",
          `TCP4-LISTEN:${tang.port},bind=${machines.main},range=${tang.allowedRange},reuseaddr,fork,max-children=32`,
          "EXEC:/usr/libexec/tangd /keys",
        ],
        user: "1000:1000",
        read_only: true,
        cap_drop: ["ALL"],
        security_opt: ["no-new-privileges:true"],
        // Revealed by git-secret before `docker compose up`
        volumes: ["./tang/keys:/keys:ro"],
        healthcheck: {
          test: `curl -fsS -o /dev/null http://${machines.main}:${tang.port}/adv`,
        },
        // The image is built locally, there is nothing to pull
        labels: { "com.centurylinklabs.watchtower.enable": "false" },
      })),
  };

  // Added after the other services so it does not renumber their caddy labels.
  const caddyService = services.caddy;
  const caddyLabels = caddyService?.labels;
  if (!caddyService || !caddyLabels || Array.isArray(caddyLabels)) {
    throw new Error("caddy service labels must be an object");
  }
  caddyService.labels = {
    ...caddyLabels,
    ...caddy.subdomainDefinition("t3", {
      reverse_proxy: `http://${machines.main}:${t3Server.port}`,
    }),
    ...caddy.subdomainDefinition("krembo", {
      reverse_proxy: `http://${machines.main}:16661`,
      redir: "/ /-/krembo/dashboard",
    }),
  };

  return {
    version: "3",
    networks: {
      caddy: {
        external: true,
      },
    },
    services,
  };
}
