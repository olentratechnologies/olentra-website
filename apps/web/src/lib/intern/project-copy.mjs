/**
 * Copying projects from another batch (the Projects page's "Copy from a batch"), worked out without
 * React (tested in apps/web/scripts/intern-project-copy.test.mjs). The server decides what is copied;
 * this only says where projects can come from and which ones the batch already has.
 */
export const COPY_LIMIT = 50;
/** Projects that belong to no batch and have no interns from one. */
export const NO_BATCH_SOURCE = "";

/** Where projects can be copied from: every other batch, the one before `batch` first, then "No batch". */
export function copySources(batches = [], batch = "") {
  const names = batches.map((row) => row.name).filter(Boolean), at = names.indexOf(batch);
  const earlier = at > 0 ? names.slice(0, at).reverse() : [], later = names.slice(at + 1);
  return [...earlier, ...later].map((name) => ({ value: name, label: name })).concat({ value: NO_BATCH_SOURCE, label: "No batch" });
}
/** The list request for one source. */
export const sourceParams = (source) => (source === NO_BATCH_SOURCE ? { noBatch: true } : { batch: source });

/** Two projects with the same name, whatever the capitals and spaces: the server's rule too. */
export const projectNameKey = (name) => String(name ?? "").trim().replace(/\s+/g, " ").toLowerCase();
/** The names a batch already has, to compare with `projectNameKey`. */
export const namesIn = (projects = []) => new Set(projects.map((project) => projectNameKey(project.name)));

/** "3 projects", "1 project". */
export const projectCount = (count) => `${count} project${count === 1 ? "" : "s"}`;
