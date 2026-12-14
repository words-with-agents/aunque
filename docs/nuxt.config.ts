export default defineNuxtConfig({
  modules: ["@vite-hub/docs/nuxt"],
  docs: {
    dir: "../content",
    base: "/",
    site: { name: "EvenIf", url: "https://evenif.wordswithagents.com", logo: "/venn.svg" },
    mcp: false,
    ogImage: false,
  },
  // Let ViteHub prerender /raw/*.md for the static Copy page action.
  agentDiscovery: { source: "auto" },
  vite: { build: { rolldownOptions: { output: { minifyInternalExports: false } } } },
  app: { head: { htmlAttrs: { lang: "en" } } },
  nitro: {
    publicAssets: [{ dir: "../site", ignore: ["*.mjs", "**/*/*", ".*"] }],
    prerender: { autoSubfolderIndex: true, ignore: [/^\/$/] },
  },
  compatibilityDate: "2026-11-01",
});
