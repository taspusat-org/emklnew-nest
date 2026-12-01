-- View userrole (pivot user x role). Bentuknya mengikuti vtrado & vusers:
-- kolom tabel apa adanya + kolom turunan hasil join (username/nama user,
-- rolename, text/memo status aktif role), supaya UserroleService tidak perlu
-- merakit join-nya sendiri di setiap request — dan supaya filter, search,
-- sort serta perhitungan posisi baris memakai sumber yang sama persis.
--
-- Catatan nama tabel: tabel usernya bernama `users` (bukan `user`, yang
-- merupakan kata kunci di Postgres).
CREATE OR REPLACE VIEW vuserrole AS
SELECT
  ur.id,
  ur.user_id,
  us.username AS user_username,
  us.name AS user_nama,
  ur.role_id,
  r.rolename,
  r.statusaktif,
  p.text AS statusaktif_text,
  p.memo AS statusaktif_memo,
  ur.modifiedby,
  ur.created_at,
  ur.updated_at
FROM userrole ur
LEFT JOIN users us ON ur.user_id = us.id
LEFT JOIN role r ON ur.role_id = r.id
LEFT JOIN parameter p ON r.statusaktif = p.id;
