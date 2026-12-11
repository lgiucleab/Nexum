-- The desktop app also asks for `profile` (name and picture shown in its
-- settings); Better Auth refuses any scope missing from the client's row.
UPDATE "oauthClient"
SET "scopes" = '["openid","email","profile","offline_access"]'
WHERE "clientId" = 'nexum-desktop';
