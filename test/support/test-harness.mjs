export async function runTests(tests) {
  let failed = false;

  for (const { name, run } of tests) {
    try {
      await run();
      console.log(`PASS ${name}`);
    } catch (error) {
      failed = true;
      console.error(`FAIL ${name}`);
      console.error(error);
    }
  }

  if (failed) {
    process.exitCode = 1;
  }
}
