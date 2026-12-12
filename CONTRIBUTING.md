# Contributing

Bug reports and fixes are welcome. For a larger change, please open an issue first so we can agree on the approach.

1. Set the project up as described in the [README](README.md#docker-quickstart).
2. Make the change on a branch, with a test that fails without it.
3. Run `npm test` in `backend` (needs MongoDB; see [Tests](README.md#tests)), and `npm run lint` and `npm run build` in `frontend`.
4. Open a pull request that says what was wrong and how you checked the fix.

Changes to calls or reconnecting are not covered by the automated tests. Please check them with two browsers, including a server restart.
