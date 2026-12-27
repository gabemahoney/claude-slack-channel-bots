// MI preparation only: call the immutable source's unchanged public adapter.
import {readFileSync} from 'node:fs';
const root = process.argv[2];
if (!root || process.argv.length !== 3) throw new Error('immutable root required');
const {baseDockerfile, readBaseRecipe} = await import(`${root}/scripts/sched-lanes/context.ts`);
process.stdout.write(baseDockerfile(readBaseRecipe(root)));
