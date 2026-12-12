// Sender engangskoder på mail. Bruger Resend (https), fordi Railway blokerer almindelig SMTP.
// Er mail ikke sat op, kan ingen logge ind (fejler sikkert) — undtagen på egen PC ved udvikling.

export type SendMail = (til: string, emne: string, tekst: string) => Promise<void>;

export function lavMailSender(env: NodeJS.ProcessEnv): SendMail {
  const noegle = env.RESEND_API_KEY, fra = env.MAIL_FRA;
  if (noegle && fra) {
    return async (til, emne, tekst) => {
      const svar = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${noegle}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from: fra, to: [til], subject: emne, text: tekst }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!svar.ok) throw new Error(`Mail kunne ikke sendes (${svar.status})`);
    };
  }
  if (env.NODE_ENV === "development") {
    return async (til, emne, tekst) => console.log(`\n--- MAIL til ${til}: ${emne}\n${tekst}\n---\n`);
  }
  return async () => { throw new Error("Mail er ikke sat op (RESEND_API_KEY og MAIL_FRA mangler)"); };
}
