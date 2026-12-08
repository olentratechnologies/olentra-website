// Certificates for the database-free preview (scripts/dev/mock-intern-backend.mjs): certificates of the
// sample interns who completed (mock-overview-data.mjs), kept in memory so generating sticks until
// the mock restarts. `intern.list` with `eligible: true` lists completed interns without one, as the
// real query does. Stories and media start empty. Every person is synthetic (example.com).
export function createCertificatesMock({ sample, roles }) {
  const people = new Map(sample.applications.map((row) => [row.id, row]));
  const roleId = (name) => roles.find((role) => role.name === name)?.id || "";
  const shape = (row) => { const person = people.get(row.applicationId) || {}; return { ...row, programId: roleId(row.program), application: { id: row.applicationId, name: person.name || row.recipient, initials: person.initials, avatarColor: person.avatarColor } }; };
  const certificates = sample.certificates.map(shape);
  let number = 101 + certificates.length;
  const text = (value) => String(value ?? "").trim().toLowerCase();
  const has = (applicationId) => certificates.some((row) => row.applicationId === applicationId);
  return {
    /** `intern.list` with `eligible: true`: completed interns without a certificate, from the intern list itself. */
    async eligible(params, listInterns) {
      const all = await listInterns({ ...params, eligible: undefined, status: "Completed", page: 1, pageSize: 100 });
      const items = all.items.filter((row) => !has(row.applicationId || row.application?.id));
      const pageSize = Math.max(1, Math.min(100, Number(params.pageSize) || 20)), page = Math.max(1, Number(params.page) || 1);
      return { ...all, items: items.slice((page - 1) * pageSize, page * pageSize), total: items.length, page, pageSize };
    },
    requests: {
      "certificate.list": (params = {}) => {
        let list = certificates;
        // The top-bar batch, by the intern each certificate belongs to.
        if (params.batch && params.batch !== "all") list = list.filter((row) => sample.interns.find((intern) => intern.applicationId === row.applicationId)?.batch === params.batch);
        for (const term of [params.search, params.query].map(text).filter(Boolean)) list = list.filter((row) => `${row.recipient} ${row.certificateNumber} ${row.applicationId}`.toLowerCase().includes(term));
        const programs = list.reduce((counts, row) => ({ ...counts, [row.programId]: (counts[row.programId] || 0) + 1 }), {});
        if (params.programId && params.programId !== "all") list = list.filter((row) => row.programId === params.programId);
        const pageSize = Math.max(1, Math.min(100, Number(params.pageSize) || 8)), page = Math.max(1, Number(params.page) || 1);
        return { items: list.slice((page - 1) * pageSize, page * pageSize), total: list.length, page, pageSize, counts: { programs, statuses: { Issued: list.length } } };
      },
      "certificate.generate": (params = {}) => {
        const created = [];
        for (const internId of params.internIds || []) {
          const intern = sample.interns.find((row) => row.id === internId || row.applicationId === internId);
          if (!intern || has(intern.applicationId)) continue;
          const person = people.get(intern.applicationId) || {};
          const row = shape({ id: `CRT-${intern.applicationId}`, applicationId: intern.applicationId, certificateNumber: `OLT-2026-${number++}`, recipient: person.name || "Intern", program: person.program || roles[0]?.name, issuedOn: new Date().toISOString().slice(0, 10), status: "Issued" });
          certificates.unshift(row);
          created.push(row);
        }
        return created;
      },
      "media.list": () => ({ items: [] }),
      "story.list": () => [],
    },
  };
}
