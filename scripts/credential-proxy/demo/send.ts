/** Only ever pipe freshly generated, synthetic data to the isolated demonstration sidecar. */
import { provisionFixture } from './host.js';

if (process.stdout.isTTY || process.argv[2] !== '--synthetic-pipe')
  throw new Error('試験専用のパイプが必要です');
await provisionFixture(
  (input) =>
    new Promise<void>((resolve, reject) => {
      process.stdout.write(input, (error) =>
        error ? reject(new Error('入力先を確認してください')) : resolve(),
      );
    }),
);
