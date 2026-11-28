# Stand-alone user document

`conf_umrs.json` requires at least one user (`users: minItems 1`), and boot
provisions each one: a Postgres role per experience, an S3 bucket per modality,
and a per-user S3 identity whose credentials are written to
`s3_configuration_file`.

- **`s3_configuration_file` is `/var/lib/umrs/s3cfg_scientist`, on the durable
  `umrs_state` volume, and must stay there.** Boot writes the user's S3 secret
  to it. Pointing it at the server's admin `/etc/umrs/s3cfg` would overwrite the
  admin credential; leaving it to the code's fallback (`~/.config/umrs/…`) puts
  it on the container's ephemeral filesystem, so every restart would mint a new
  secret and invalidate the old one. It never leaves the server — this is not
  the client-delivered s3cfg lane of gap D-16.
- **The embedder is the image's bundled `/opt/umrs/models/e5-base-v2`**
  (768-d) — the same e5-base-v2 embedding space the cluster sites use, so
  `.kb` bundles move between stand-alone and remote with their vectors intact
  (2026-10-15: the config had M0's hand-staged `/models/e5-base-v2`, which
  nothing stages now — the rag service died on it live). `./standalone.sh
  embedder pull` stages a *different* embedder into `/models/<name>` for
  `UMRS_KNOWLEDGE_EMBED_MODEL`. Changing it after vectors exist is not
  supported yet (ADR-090 D-4); on a dev stack, `./standalone.sh reset --yes`
  starts over.
- **A different embedder must be a registered embedding space** (ADR-083 D-1,
  2026-11-27, slice KN-S5). The knowledge writer refuses vectors of a model no
  active space owns (`knowledge.embedding_space_unregistered`). The bundled
  e5-base-v2 space is seeded by migration, under its names
  `/opt/umrs/models/e5-base-v2`, `/models/e5-base-v2` and
  `intfloat/e5-base-v2`, so the default needs no step. For another model,
  declare it in `site.yaml` (seeded on the first write):

  ```yaml
  knowledge:
    embedding_spaces:
      - {space_id: me5b, model_name: /models/me5b, dimension: 768,
         model_ref: intfloat/multilingual-e5-base,
         query_prefix: "query: ", document_prefix: "passage: "}
  ```

  An alternative is `umrs-server admin embedding-space register --space-id me5b
  --model-name /models/me5b --dimension 768`, run in the umrs-server
  container. `umrs-server admin embedding-space list --all` shows the registry.
  After registering a space, run `umrs-server admin embedding-space index`
  (add `--dry-run` to see the statements first) to build its HNSW index;
  without it vector reads still work as exact scans.
- `model` requires `return_type` (`shared/json_config.py`); the older example
  in `umrs/docker/user_files/` omits it and would fail validation.
