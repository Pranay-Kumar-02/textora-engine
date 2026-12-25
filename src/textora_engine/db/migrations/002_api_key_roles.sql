-- Role granted to requests made with each API key
ALTER TABLE api_keys ADD COLUMN role TEXT NOT NULL DEFAULT 'MEMBER';
