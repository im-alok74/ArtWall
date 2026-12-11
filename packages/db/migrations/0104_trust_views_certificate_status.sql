-- The two trust views count only certificates that currently stand: draft and
-- revoked rows are excluded. coa_level is kept as a column; the P2-P4 ladder is
-- the same as in 0052.

create or replace view artwork_provenance_levels as
select
  a.id as artwork_id,
  case
    when exists (select 1 from mint_commitments m where m.artwork_id = a.id and m.status = 'minted') then 4
    when exists (select 1 from mint_commitments m where m.artwork_id = a.id and m.status = 'committed') then 3
    when exists (select 1 from mint_commitments m where m.artwork_id = a.id and m.status in ('pending', 'failed')) then 2
    when exists (select 1 from coa_certificates c where c.artwork_id = a.id and c.coa_level >= 1 and c.status not in ('draft', 'revoked')) then 1
    else 0
  end as provenance_level
from artworks a;

create or replace view artwork_transaction_eligibility as
select
  a.id as artwork_id,
  (
    a.lifecycle_status = 'published'
    and u.identity_verified = true
    and exists (select 1 from coa_certificates c where c.artwork_id = a.id and c.coa_level >= 1 and c.status not in ('draft', 'revoked'))
  ) as transaction_eligible
from artworks a
join "user" u on u.id = a."userId";
