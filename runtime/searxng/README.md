# Web search runtime (SearXNG)

Optional. When the user installs «Buscador web» in Settings › Local models, the
app prepares, inside its own data folder, a private Python 3.12 environment
(with uv), the SearXNG source pinned in `manifest.json` (checked by SHA-256)
and the hash-locked packages of `requirements.lock`. Nothing here is bundled
with the app but these few files.

- `serve.py` answers only on 127.0.0.1, only to requests carrying the token of
  that launch, and stops when the app closes its standard input.
- `settings.yml` keeps the JSON API and a short list of general and academic
  engines; engines that answer with a CAPTCHA are left alone.
- `shims/pwd.py` lets SearXNG import on Windows.

These files come from the managed SearXNG of Nodus, by the same author, under
the AGPL-3.0, like SearXNG itself. The installed copy carries SearXNG's
licence and a notice of the two small changes made to it.
