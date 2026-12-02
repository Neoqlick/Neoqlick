-- Add Now match safety banner window and Now report snapshot columns.
ALTER TABLE "swipe_matches" ADD COLUMN IF NOT EXISTS "safety_until" TIMESTAMPTZ(3);
ALTER TABLE "swipe_reports" ADD COLUMN IF NOT EXISTS "now_snapshot" JSONB;

-- Seed curated major cities for Swipe Now (all >= 100k population) and set NOW ceiling to EVERYONE.
INSERT INTO "swipe_now_cities" ("id", "country_code", "name", "stage", "created_at")
VALUES
  ('ES-madrid', 'ES', 'Madrid', 'EVERYONE', NOW()),
  ('ES-barcelona', 'ES', 'Barcelona', 'EVERYONE', NOW()),
  ('ES-valencia', 'ES', 'Valencia', 'EVERYONE', NOW()),
  ('ES-sevilla', 'ES', 'Sevilla', 'EVERYONE', NOW()),
  ('ES-zaragoza', 'ES', 'Zaragoza', 'EVERYONE', NOW()),
  ('ES-malaga', 'ES', 'Málaga', 'EVERYONE', NOW()),
  ('ES-murcia', 'ES', 'Murcia', 'EVERYONE', NOW()),
  ('ES-palma', 'ES', 'Palma', 'EVERYONE', NOW()),
  ('ES-las-palmas', 'ES', 'Las Palmas', 'EVERYONE', NOW()),
  ('ES-bilbao', 'ES', 'Bilbao', 'EVERYONE', NOW()),
  ('ES-alicante', 'ES', 'Alicante', 'EVERYONE', NOW()),
  ('ES-cordoba', 'ES', 'Córdoba', 'EVERYONE', NOW()),
  ('ES-valladolid', 'ES', 'Valladolid', 'EVERYONE', NOW()),
  ('ES-vigo', 'ES', 'Vigo', 'EVERYONE', NOW()),
  ('ES-gijon', 'ES', 'Gijón', 'EVERYONE', NOW()),
  ('ES-granada', 'ES', 'Granada', 'EVERYONE', NOW()),
  ('GB-london', 'GB', 'London', 'EVERYONE', NOW()),
  ('GB-manchester', 'GB', 'Manchester', 'EVERYONE', NOW()),
  ('FR-paris', 'FR', 'Paris', 'EVERYONE', NOW()),
  ('FR-lyon', 'FR', 'Lyon', 'EVERYONE', NOW()),
  ('DE-berlin', 'DE', 'Berlin', 'EVERYONE', NOW()),
  ('DE-munich', 'DE', 'Munich', 'EVERYONE', NOW()),
  ('IT-rome', 'IT', 'Rome', 'EVERYONE', NOW()),
  ('IT-milan', 'IT', 'Milan', 'EVERYONE', NOW()),
  ('PT-lisbon', 'PT', 'Lisbon', 'EVERYONE', NOW()),
  ('PT-porto', 'PT', 'Porto', 'EVERYONE', NOW()),
  ('NL-amsterdam', 'NL', 'Amsterdam', 'EVERYONE', NOW()),
  ('BE-brussels', 'BE', 'Brussels', 'EVERYONE', NOW()),
  ('AT-vienna', 'AT', 'Vienna', 'EVERYONE', NOW()),
  ('CH-zurich', 'CH', 'Zurich', 'EVERYONE', NOW()),
  ('IE-dublin', 'IE', 'Dublin', 'EVERYONE', NOW()),
  ('US-new-york', 'US', 'New York', 'EVERYONE', NOW()),
  ('US-los-angeles', 'US', 'Los Angeles', 'EVERYONE', NOW()),
  ('US-miami', 'US', 'Miami', 'EVERYONE', NOW()),
  ('US-san-francisco', 'US', 'San Francisco', 'EVERYONE', NOW()),
  ('MX-ciudad-de-mexico', 'MX', 'Ciudad de México', 'EVERYONE', NOW()),
  ('MX-guadalajara', 'MX', 'Guadalajara', 'EVERYONE', NOW()),
  ('MX-monterrey', 'MX', 'Monterrey', 'EVERYONE', NOW()),
  ('CO-bogota', 'CO', 'Bogotá', 'EVERYONE', NOW()),
  ('CO-medellin', 'CO', 'Medellín', 'EVERYONE', NOW()),
  ('AR-buenos-aires', 'AR', 'Buenos Aires', 'EVERYONE', NOW()),
  ('CL-santiago', 'CL', 'Santiago', 'EVERYONE', NOW()),
  ('BR-sao-paulo', 'BR', 'São Paulo', 'EVERYONE', NOW()),
  ('BR-rio-de-janeiro', 'BR', 'Rio de Janeiro', 'EVERYONE', NOW())
ON CONFLICT ("id") DO NOTHING;

INSERT INTO "swipe_social_switches" ("feature", "stage", "updated_at")
VALUES ('NOW', 'EVERYONE', NOW())
ON CONFLICT ("feature") DO UPDATE
SET "stage" = 'EVERYONE',
    "updated_at" = NOW();
