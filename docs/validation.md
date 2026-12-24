# Validation record

## Automated checks

Run from the repository root after installing development dependencies.

```sh
npm run lint
npm test -- --runInBand
npm run test:package
```

The transport tests open an ephemeral HTTP server on loopback to exercise native fetch body timeouts, connection interruption, and caller cancellation. The test environment must allow local sockets.

The package check builds and packs the library, installs the archive offline in a temporary consumer, checks the exported version and injected transport, and compiles a TypeScript consumer against the installed declarations. Temporary files are removed after the check. CI runs these checks on Node 18, 20, and 22.

## Live observation on 2026-11-21

The execution environment used Node 24.22.3 on Linux. Each attempt used one request attempt and a finite timeout.

| Attempt | Observation |
| --- | --- |
| Native fetch with default network configuration | Connection failed with `ECONNREFUSED`; no Instagram response was available. |
| Native fetch with Node's `--use-env-proxy` option and the library's headers | `getProfile('instagram')` reached the configured network route and received HTTP 404, `Content-Type: text/html; charset=utf-8`, with no redirect. |
| curl through the environment's configured proxy | The same endpoint returned an HTML 404 page titled `Page Not Found` on Instagram. |

These observations do not establish whether the endpoint changed or whether access was restricted in this environment. An HTML 404 from a JSON endpoint now produces `HTTP_ERROR` with status 404, rather than asserting that the requested profile is missing.

## Pending live compatibility checks

Successful collection still needs verification in the intended deployment environment. Record the environment, date, outcome, and media format for each check.

- Profile metadata and counters.
- Recent posts with media enrichment enabled and disabled.
- Individual image, video, and carousel posts.
- Numeric media identifier and whether the shortcode fallback remains necessary.

Use a small number of public examples. Keep credentials and account-specific network configuration out of recorded results. Automated tests establish behavior under the tested responses; they do not establish current availability of Instagram's endpoints.
