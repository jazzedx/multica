import { z } from "zod";
import { AppConnectionSchema } from "../api/schemas";

/** GET /api/apps/site/{slug}/info: what the site app sign-in form starts from. */
export const SiteAppInfoSchema = z.object({
  slug: z.string().min(1),
  name: z.string().catch(""),
  default_site: z.string().catch(""),
  existing: AppConnectionSchema.nullable().optional().catch(null),
  personal_account: z.object({
    configured: z.boolean().catch(false),
    username: z.string().optional().catch(undefined),
  }).nullable().optional().catch(null),
}).loose();

export const SiteAppConnectResponseSchema = z.object({ connection: AppConnectionSchema }).loose();
