// Bump both when shipping. Format web-MAJOR.MINOR or web-MAJOR.MINOR.PATCH: after web-2.9 comes web-3.0, then web-3.1, then web-3.1.1 (tools/deploy_web.sh checks the
// format and refuses to deploy a version that sorts below the live one). index.html's ?v= query strings must match VERSION (tools/deploy_web.sh checks this).
export const VERSION = 'web-3.1.1';
export const BUILD = 'web-3.1.1 (2026-11-28)';
