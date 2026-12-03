-- Use names rather than a fixed id: operators may already have added custom roles.
INSERT OR IGNORE INTO role (name, description)
VALUES ('artteam', 'May publish first-party avatar items as Coach');

-- Preserve grants from the initial first-party publishing implementation.
INSERT OR IGNORE INTO account_role (account_id, role_id, granted_at, granted_by)
SELECT a.account_id, r.role_id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), NULL
FROM account a JOIN role r ON r.name = 'artteam'
WHERE json_extract(a.data, '$.isArtTeam') = 1;

UPDATE account SET data = json_remove(data, '$.isArtTeam')
WHERE json_type(data, '$.isArtTeam') IS NOT NULL;
