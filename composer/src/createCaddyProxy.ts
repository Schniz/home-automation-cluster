export function createCaddyProxy({ rootDomain }: { rootDomain: string }) {
  let index = 0;

  function usingUpstreams(
    subdomain: string,
    port: number
  ): Record<string, string> {
    return {
      ...root(),
      ...subdomainDefinition(subdomain, {
        reverse_proxy: `{{upstreams ${port}}}`,
      }),
    };
  }

  /**
   * Like `usingUpstreams`, but sends some paths to other ports of the same
   * container. Paths in the same `routes` item share one matcher. Everything
   * that matches no route goes to `defaultPort`.
   *
   * Emits nested numbered handles inside the host handle, for example:
   *   caddy_0.N_handle.0_@p0: path /sync* /mcp*
   *   caddy_0.N_handle.0_handle: @p0
   *   caddy_0.N_handle.0_handle.reverse_proxy: {{upstreams 4000}}
   *   caddy_0.N_handle.1_reverse_proxy: {{upstreams 3000}}
   * Caddy runs the handles in numeric order, so the fallback is last.
   * Same as `usingUpstreams`, the host number comes from the call order.
   */
  function usingPathUpstreams(
    subdomain: string,
    routes: { paths: string[]; port: number }[],
    defaultPort: number
  ): Record<string, string> {
    const nested: Record<string, string> = {};
    routes.forEach(({ paths, port }, i) => {
      nested[`${i}_@p${i}`] = `path ${paths.join(" ")}`;
      nested[`${i}_handle`] = `@p${i}`;
      nested[`${i}_handle.reverse_proxy`] = `{{upstreams ${port}}}`;
    });
    nested[`${routes.length}_reverse_proxy`] = `{{upstreams ${defaultPort}}}`;
    return {
      ...root(),
      ...subdomainDefinition(subdomain, nested),
    };
  }

  function root() {
    return {
      caddy_0: `*.${rootDomain}`,
      "caddy_0.tls.dns": "vercel {env.VERCEL_API_TOKEN}",
    };
  }

  function subdomainDefinition(
    subdomain: string,
    options: Record<string, string>
  ): Record<string, string> {
    const current = ++index;
    const name = subdomain.replace(/[^A-z0-9_]/g, "");
    const properties = Object.fromEntries(
      Object.entries(options).map(([key, value]) => {
        const newKey = `caddy_0.${current}_handle.${key}`;
        return [newKey, value];
      })
    );

    return {
      [`caddy_0.${current}_@${name}`]: `host ${subdomain}.${rootDomain}`,
      [`caddy_0.${current}_handle`]: `@${name}`,
      [`caddy_${current}`]: `http://${name}`,
      [`caddy_${current}.redir`]: `https://${subdomain}.${rootDomain}{uri}`,
      ...properties,
    };
  }

  return {
    usingUpstreams,
    usingPathUpstreams,
    subdomainDefinition,
    root,
  };
}
