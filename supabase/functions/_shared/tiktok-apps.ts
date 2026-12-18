// Apps do TikTok Shop Partner Center. Cada loja autoriza o app da propria conta de vendedor
// (app privado "inhouse" so aceita a loja dona). O token so funciona com o app que o emitiu:
// oauth_tokens_tiktok.app_ref guarda qual foi (null = app da Ottz).
export type AppTikTok = { ref: string | null; key: string; secret: string; serviceId: string };

export function appsTikTok(): AppTikTok[] {
  const lista: AppTikTok[] = [
    { ref: null, key: (Deno.env.get("TIKTOK_APP_KEY") || "").trim(), secret: (Deno.env.get("TIKTOK_APP_SECRET") || "").trim(), serviceId: "7688253775070136085" },
    { ref: "BUMI", key: (Deno.env.get("TIKTOK_APP_KEY_BUMI") || "").trim(), secret: (Deno.env.get("TIKTOK_APP_SECRET_BUMI") || "").trim(), serviceId: "7720515719561922305" },
  ];
  return lista.filter((a) => a.key && a.secret);
}

export function appDoToken(appRef: string | null | undefined): AppTikTok | null {
  const ref = appRef ? String(appRef).toUpperCase() : null;
  return appsTikTok().find((a) => a.ref === ref) ?? null;
}
