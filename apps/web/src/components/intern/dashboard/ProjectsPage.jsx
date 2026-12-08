"use client";

// Projects (/intern/dashboard/projects) is projects/ProjectsWorkspace.jsx. The cover artwork and the
// active-intern picker live in projects/ProjectParts.jsx; they're re-exported here because the
// project page imports the picker from this file.
export { GeometricArtwork, TeamPicker } from "./projects/ProjectParts";
export { default, default as ProjectsPage } from "./projects/ProjectsWorkspace";
