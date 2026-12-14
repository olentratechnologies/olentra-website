import * as Popover from "@radix-ui/react-popover";
import { Filter } from "lucide-react";
import { AI_RECOMMENDATIONS } from "@/lib/intern/applications-model.mjs";
import { AVAILABILITY, ADVANCED, AI_STATES, READINESS, clearAdvanced } from "@/lib/intern/public-assignments-model.mjs";
import { Button, cx, kitStyles } from "../kit";
import styles from "../applications/applications.module.css";
import own from "./public-assignments-workspace.module.css";

export default function AssignmentFilters({ state, update }) {
  const count = Object.keys(ADVANCED).filter(key => state[key]).length;
  const bind = key => ({ value: state[key], onChange: event => update({ [key]: event.target.value }) });
  const badScore = state.minAi && state.maxAi && Number(state.minAi) > Number(state.maxAi);
  const badDate = state.submittedFrom && state.submittedTo && state.submittedFrom > state.submittedTo;
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <Button icon={Filter}>Filters{count > 0 && <span className={styles.filterCount}>{count}</span>}</Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content aria-label="Submission filters" className={cx(kitStyles.menu, styles.filterPanel, own.assignmentFilterPanel)} side="bottom" align="end" sideOffset={6} collisionPadding={12}>
          <div className={own.assignmentFilterBody}>
            <section>
              <h3>Candidate profile</h3>
              <div className={own.assignmentFilterGrid}>
                {["college", "skill"].map(key => (
                  <label key={key} className={styles.field}><span>{ADVANCED[key]}</span>
                    <input type="search" maxLength={120} {...bind(key)} />
                  </label>
                ))}
                {Object.entries(AVAILABILITY).map(([key, label]) => (
                  <label key={key} className={styles.field}><span>{label}</span>
                    <select {...bind(key)}>
                      <option value="">Any</option>
                      <option value="yes">{key === "reviewed" ? "Completed" : "Available"}</option>
                      <option value="no">{key === "reviewed" ? "Not reviewed" : "Missing"}</option>
                    </select>
                  </label>
                ))}
                <label className={styles.field}><span>Résumé recommendation</span>
                  <select {...bind("resumeRecommendation")}>
                    <option value="">All recommendations</option>
                    {AI_RECOMMENDATIONS.map(value => <option key={value}>{value}</option>)}
                  </select>
                </label>
                {["minResume", "maxResume"].map(key => (
                  <label key={key} className={styles.field}><span>{ADVANCED[key]}</span>
                    <input type="number" min="0" max="10" step="0.1" placeholder={key === "minResume" ? "0" : "10"} {...bind(key)} />
                  </label>
                ))}
              </div>
              {[state.minResume, state.maxResume].some(value => Number(value) < 0 || Number(value) > 10)
                ? <p role="alert">Enter a résumé score between 0 and 10.</p>
                : state.minResume && state.maxResume && Number(state.minResume) > Number(state.maxResume) && <p role="alert">Minimum résumé score must be at most the maximum.</p>}
            </section>
            <section>
              <h3>Assignment AI review</h3>
              <div className={own.assignmentFilterGrid}>
                <label className={styles.field}><span>AI status</span>
                  <select {...bind("aiStatus")}>
                    <option value="">All statuses</option>
                    {Object.entries(AI_STATES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                  </select>
                </label>
                <label className={styles.field}><span>AI readiness</span>
                  <select {...bind("readiness")}>
                    <option value="">All recommendations</option>
                    {READINESS.map(value => <option key={value}>{value}</option>)}
                  </select>
                </label>
                {["minAi", "maxAi"].map(key => (
                  <label key={key} className={styles.field}><span>{ADVANCED[key]}</span>
                    <input type="number" min="0" max="10" step="0.1" placeholder={key === "minAi" ? "0" : "10"} {...bind(key)} />
                  </label>
                ))}
              </div>
              {[state.minAi, state.maxAi].some(value => Number(value) < 0 || Number(value) > 10)
                ? <p role="alert">Enter a score between 0 and 10.</p>
                : badScore && <p role="alert">Minimum score must be at most the maximum.</p>}
            </section>
            <section>
              <h3>Submission dates · local time</h3>
              <div className={own.assignmentFilterGrid}>
                {["submittedFrom", "submittedTo"].map(key => (
                  <label key={key} className={styles.field}><span>{ADVANCED[key]}</span>
                    <input type="date" {...bind(key)} />
                  </label>
                ))}
              </div>
              {badDate && <p role="alert">End date must be on or after the start date.</p>}
            </section>
          </div>
          <div className={own.assignmentFilterActions}>
            <Button variant="ghost" onClick={() => update(clearAdvanced())} disabled={!count}>Reset filters</Button>
            <Popover.Close asChild><Button variant="primary">Done</Button></Popover.Close>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
