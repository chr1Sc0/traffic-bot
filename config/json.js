// Scope: configuration for authorized lab traffic and customer-consented PoCs.
const fs = require('node:fs');

/** Read a JSON input file; errors name the file but never echo its contents. */
function readJson(filename, label) {
  let contents;
  try {
    contents = fs.readFileSync(filename, 'utf8');
  } catch (error) {
    throw new Error(`Cannot read ${label} file ${filename}: ${error.code}`, { cause: error });
  }
  try {
    return JSON.parse(contents);
  } catch {
    throw new Error(
      `${label} file ${filename} must contain valid JSON (no comments or trailing commas)`
    );
  }
}

module.exports = { readJson };
