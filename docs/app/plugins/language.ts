export default defineNuxtPlugin(() => {
  const route = useRoute();
  useHead(() => ({
    htmlAttrs: { lang: route.path.startsWith("/docs/guia") ? "es" : "en" },
  }));
});
