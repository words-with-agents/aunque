export default defineNuxtConfig({
  modules: ["@vite-hub/docs/nuxt"],
  docs: {
    dir: "../content",
    site: { name: "Prompts" },
    mcp: false,
    ogImage: false,
  },
  // Let ViteHub prerender /raw/*.md for the static Copy page action.
  agentDiscovery: { source: "auto" },
  vite: { build: { rolldownOptions: { output: { minifyInternalExports: false } } } },
  nitro: { prerender: { autoSubfolderIndex: true } },
  routeRules: { "/": { redirect: "/docs/prompts", prerender: true } },
  compatibilityDate: "2026-11-01",
});
