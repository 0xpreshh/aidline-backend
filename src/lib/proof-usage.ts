/**
 * SQL condition that is true when a milestone release uses the proof `p`. A release is linked by
 * `proof_id`, and also counts when only its `proof_uri` names the proof, so a row written without
 * the link is never treated as unused. Shared by the campaign proofs list and the orphan cleanup,
 * so both agree on what "used" means. Use it with the proofs table aliased as `p`.
 */
export const PROOF_USED_BY_RELEASE = `EXISTS (
  SELECT 1 FROM milestone_releases r
  WHERE r.proof_id = p.id OR r.proof_uri LIKE '%' || p.id::text || '%'
)`;
