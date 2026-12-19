// The unit tests describe the code's own defaults (the production hosts, the API on port 4000), so
// they must not read the developer's shell: a stack running locally sets these. A test that needs
// one sets it with `vi.stubEnv` and takes it back with `vi.unstubAllEnvs`.
for (const name of [
  'SITE_URL',
  'NEXT_PUBLIC_SITE_URL',
  'API_URL',
  'PUBLIC_API_URL',
  'VIDEOCHAT_WS_URL',
  'LEGAL_OWNER_NAME',
]) {
  delete process.env[name];
}
