# @laoban/node-clipboard

Implements the existing ClipboardWriter using native platform clipboard helpers. The root CLI supplies the same writer to log, migration and architecture reports; the commands own what is copied and when.

`pnpm --filter @laoban/node-clipboard test` exercises platform command selection, UTF-8 transport and failures.
