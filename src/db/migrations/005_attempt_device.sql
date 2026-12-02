-- Failed sign-ins made with a remembered-browser cookie, so a stolen browser is limited on its own count.
ALTER TABLE login_attempts ADD COLUMN device TEXT;
