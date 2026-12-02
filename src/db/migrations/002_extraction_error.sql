-- Set when the AI could not read the document; the order is created empty so a person can type it in.
ALTER TABLE orders ADD COLUMN extraction_error TEXT;
