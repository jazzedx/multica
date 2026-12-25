import { z } from "zod";

/**
 * A colleague's personal copy of a shared agent, for display only. This is all
 * a member may know about it; it is not an `Agent` and grants nothing.
 */
export interface PersonalCopyIdentity {
  id: string;
  name: string;
  avatar_url: string | null;
  owner_id: string | null;
  definition_source_id: string | null;
}

const PersonalCopySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  avatar_url: z.string().nullable().catch(null),
  owner_id: z.string().nullable().catch(null),
  definition_source_id: z.string().nullable().catch(null),
});

/** One unreadable row costs that row its name, not everybody else's. */
export const PersonalCopiesSchema = z
  .array(PersonalCopySchema.nullable().catch(null))
  .transform((rows) => rows.filter((row) => row !== null));
