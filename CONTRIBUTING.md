# Contributing

Bug reports and fixes are welcome. For a larger change, please open an issue first so we can agree on the approach.

1. Set the project up as described in the [README](README.md#docker-quickstart).
2. Make the change on a branch, with a test that fails without it.
3. Run `npm test` in `backend` (needs MongoDB; see [Tests](README.md#tests)), and `npm run lint`, `npm test` and `npm run build` in `frontend`.
4. Open a pull request that says what was wrong and how you checked the fix.

The automated tests do not cover calls, reconnecting in the browser or typing in the editor. Please check changes to these with two browsers, ideally one on Windows and one on macOS or Linux, and include a server restart.
