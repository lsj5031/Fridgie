# Third-party notices and distribution scope

Board project code uses Apache-2.0, as declared in the workspace manifests; the
complete text is in `LICENSE`. This does not relicense third-party code or
establish rights to artwork whose origin has not been documented.

## Material included in this source checkout

- **nsh-core 0.2.0**, Longbridge: Apache-2.0.
  Copyright 2026 Longbridge <https://longbridge.com>.
  Full upstream terms: `vendor/nsh-core/LICENSE-APACHE`; pinned source and local
  modifications: `vendor/nsh-core/PROVENANCE.md`. The pinned upstream root
  `NOTICE` URL returned 404 during this review; no separate upstream NOTICE
  was found or invented.
- **Sticker Forge**, CatsJuice, commit
  `068caa49eef69745564a5debbc01bab3fcd31042`:
  https://github.com/CatsJuice/sticker-forge .
  Its shader/interaction implementation was consulted as documented in
  `docs/aesthetic-fixes-and-review.md`. Conservatively retain the complete
  upstream MIT notice in `licenses/Sticker-Forge-MIT.txt` with source and any
  binary distribution. This acknowledgment neither asserts substantial copying
  nor certifies independent authorship or legal clearance.
- **Bundled fonts**, all SIL Open Font License 1.1:
  - Spectral, Copyright 2017 The Spectral Project Authors:
    `assets/fonts/spectral/`.
  - Alegreya Sans, Copyright 2013 The Alegreya Sans Project Authors:
    `assets/fonts/alegreya-sans/`.
  - DM Mono, Copyright 2020 The DM Mono Project Authors:
    `assets/fonts/dm-mono/`.

  Each directory contains the upstream `OFL.txt`; provenance and the subsetting
  note are in `assets/fonts/README.md`. The named font files are modified
  subsets (Latin glyph range and normalised family names), not verbatim
  upstream releases; the reserved font names remain subject to the OFL.
- **Archivo Black** (art-direction prototypes only), Copyright 2018 The
  Archivo Project Authors, SIL Open Font License 1.1:
  `assets/web/prototypes/fonts/`. Not linked into the desktop binary.
- **Artwork**: `assets/` contains logos, icons and format conversions. The icon
  script documents conversion, not the original artwork's authorship/rights.
  Maintainer confirmation of original asset provenance and permission is still
  required before public distribution; no authorship or rights are invented here.

## Rust dependencies and local binary builds

Registry source is not vendored here except `nsh-core`. `Cargo.lock` identifies
the exact registry dependencies, whose own licenses remain applicable. The
desktop includes GPUI Kit/GPUI/WebView, NSH, image/text/rendering dependencies;
the CLI/core include SQLite (`libsqlite3-sys` with bundled SQLite), serde, clap,
chrono and others. These are not all Apache-only. Transitive licenses include
MIT, BSD, ISC, Unicode, Zlib, MPL-2.0 and alternatives.

This source notice is **not a complete binary redistribution license bundle**.
Before shipping a binary, collect the full copyright/license/NOTICE materials
for the exact target's linked and embedded dependencies, including native
sources, embedded GPUI assets and applicable MPL source obligations. Distinguish
build-only tools (for example cbindgen) from shipped code (for example option-ext);
do not infer obligations or clearance solely from SPDX metadata. Repeat this
review when the lockfile, features, target, assets or package contents change.

No binary is published by this change. Local `.app` assembly includes these
source notices but is not a legally or operationally validated release package.
See `docs/release-fixes.md` for the remaining distribution gates.
