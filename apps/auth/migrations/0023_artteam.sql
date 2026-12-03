-- Use names rather than a fixed id: operators may already have added custom roles.
INSERT OR IGNORE INTO role (name, description)
VALUES ('artteam', 'May publish first-party avatar items as Coach');
