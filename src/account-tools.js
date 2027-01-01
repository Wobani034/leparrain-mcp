import { z } from "zod";
import { accountRequest } from "./backend.js";

const program = z.string().trim().min(1).max(160);
const limit = z.number().int().min(1).max(20).default(8);
const offset = z.number().int().nonnegative().max(100000).default(0);
const comment = z.string().max(500).optional();

// Never relay an entire account, a reviewer's profile or a backend error.
export const accountTools = {
  list_my_announcements: {
    title: "Mes annonces",
    description: "Liste vos annonces et leur statut, des plus récentes aux plus anciennes. Utilisez offset pour la page suivante.",
    inputSchema: { limit, offset },
    path: a => "announcements?limit=" + a.limit + "&offset=" + a.offset,
    select: d => ({
      count: d.count,
      announcements: d.announcements.map(({ program, title, status, url }) => ({ program, title, status, url })),
    }),
  },
  list_my_links: {
    title: "Mes liens et codes",
    description: "Retrouve uniquement vos liens et codes personnels. Précisez le programme pour limiter la réponse.",
    inputSchema: { program: program.optional(), limit, offset },
    path: () => "me/links",
    select: (d, a) => {
      const pairs = Object.entries(d.links).filter(([slug]) => !a.program || slug === a.program);
      return {
        count: pairs.length,
        links: pairs.slice(a.offset, a.offset + a.limit).map(([slug, link]) => ({
          program: slug, referral_url: link.referral_url, referral_code: link.referral_code,
        })),
      };
    },
  },
  match_my_programs: {
    title: "Retrouver mes parrainages",
    description: "À la demande du membre, classe les domaines qu’il a validés selon la prime parrain, les clics et copies sur 30 jours et les autres annonces visibles. Aucune inscription ou conversion garantie. Aucune lecture de boîte mail. Jamais de message, adresse, code, lien ou donnée de contact. unmatched contient les numéros de lignes sans correspondance sûre, à partir de 1. existing indique une annonce existante. Ne retenir en priorité que les résultats priority=true.",
    inputSchema: {
      signals: z.array(z.strictObject({
        domain: z.string().trim().toLowerCase().max(120).regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/),
        evidence: z.enum(["compte", "parrainage", "facture", "commande", "bienvenue"])
          .describe("compte si déclaré par le membre, parrainage si invitation personnelle à partager, sinon indice constaté. Exclure les newsletters."),
      })).min(1).max(50),
    },
    post: true,
    path: () => "discovery",
    select: d => ({
      unmatched: d.unmatched,
      results: d.results.map(({ name, slug, evidence, reward, euros, interactions30d, otherAds, existing, priority, site, guide, editor }) =>
        ({ name, slug, evidence, reward, euros, interactions30d, otherAds, existing, priority, site, guide, editor })),
    }),
  },
  get_my_opportunities: {
    title: "Mes opportunités",
    description: "Identifie les annonces à améliorer et les programmes sur lesquels vous pourriez publier.",
    inputSchema: { limit },
    path: a => "opportunities?limit=" + a.limit,
    select: d => ({
      summary: d.summary,
      improve: d.improvement_opportunities.map(({ program, recommendations }) => ({ program, recommendations })),
      publish: d.publish_opportunities.map(({ program, reason }) => ({ program, reason })),
    }),
  },
  get_program_reviews: {
    title: "Lire les avis",
    description: "Consulte la note globale, votre avis et les commentaires sur un programme.",
    inputSchema: { program },
    path: a => "reviews?program=" + encodeURIComponent(a.program),
    select: d => ({
      program: d.program.slug, aggregate: d.aggregate,
      my_rating: d.my_review?.rating ?? null,
      reviews: d.reviews.slice(0, 10).map(({ rating, comment, created_at }) => ({ rating, comment, created_at })),
    }),
  },
  rate_program_referral: {
    title: "Donner mon avis",
    description: "Publie ou remplace votre avis après confirmation de la note et du commentaire exacts.",
    inputSchema: { program, rating: z.number().int().min(1).max(5), comment },
    write: true,
    path: () => "reviews",
    select: d => ({ rating: d.review.rating, created: d.review.created }),
  },
  report_referral_feedback: {
    title: "Signaler le résultat d’un parrainage",
    description: "Après accord, indique si le lien ou le code exact fourni a fonctionné. Ne devinez ni le lien ni le résultat.",
    inputSchema: { program, target_type: z.enum(["primary_link", "community_link", "code"]),
      target_value: z.string().min(1).max(500), worked: z.boolean(), comment },
    write: true,
    path: () => "referral-feedback",
    select: d => ({ recorded: d.recorded, worked: d.worked, fallback: d.fallback ?? null }),
  },
};

export async function accountResult(tool, token, args) {
  try {
    const response = await accountRequest(token, tool.path(args), (tool.write || tool.post) ? args : undefined);
    const data = tool.select(response, args);
    return { text: JSON.stringify(data), data };
  } catch {
    return { isError: true, text: tool.write
      ? "Enregistrement non confirmé. Vérifiez votre compte avant de recommencer."
      : "Ces informations sont indisponibles. Vérifiez votre connexion à Le Parrain." };
  }
}
