-- Common: public Supabase Storage bucket for user avatars.
-- Uploads are performed server-side with the service-role key (no anon/authenticated
-- storage policies are created, so clients cannot upload, list, or delete objects).
-- Objects are served publicly by URL from the CDN: /storage/v1/object/public/avatars/<path>.

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('avatars', 'avatars', TRUE, 262144, ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO UPDATE
SET public = EXCLUDED.public,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;
