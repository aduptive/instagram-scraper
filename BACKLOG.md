# Backlog

## Homepage and demo

- Build a small homepage with installation, runnable usage examples, and sample profile, image, video, and carousel results.
- Start with clearly labeled sample data. A live demo needs a server-side endpoint, cache, request limits, and a defined hosting budget.
- Keep credentials on the server and show the time and outcome of the last successful collection.
- Link to the npm package, source, API documentation, and known limitations.

## Network deployment guidance

- Document the maintainer's experience of blocked requests from major datacenter networks and successful collection using Apify with residential egress.
- Reproduce and record the environment, date, endpoint, response classification, and request volume before making broader compatibility claims.
- Add a prominent README deployment note and generic proxy integration examples in a later documentation update.
- Evaluate provider integrations, trial credits, and sponsorship separately after technical validation.

## Library improvements to evaluate

- Request and retry events for timing, diagnostics, and application metrics.
- Profile URL and username normalization with explicit input validation.
- Representative live compatibility checks for profiles, images, videos, and carousels, including verification of the media identifier fallback.

## Separate product exploration

- Explore a configurable social feed widget for WordPress and static or frontend-framework websites.
- Evaluate rendering, caching, installation, support, and pricing as a separate product built on the library.
