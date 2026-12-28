/* Configuration de Paged.js pour l'aperçu A4 d'Elen Docs.
   Fichier séparé (et non script en ligne) pour rester compatible avec une politique
   de sécurité stricte (CSP sans 'unsafe-inline') dans l'application Windows Tauri. */
window.PagedConfig = {
  auto: true,
  before: function () { document.documentElement.setAttribute('data-paged', 'working'); },
  after: function () { document.documentElement.setAttribute('data-paged', 'ready'); }
};
