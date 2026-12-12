// @jervis/geometry — pure geometry, phase 3.
//
// Phase 2 ships the object registry (types, defaults, capabilities) because the
// command grammar and the action engine both need it. Generators, topology,
// measurement and cross-sections land in phase 3. This package must never
// import React, Three.js or touch the DOM, so it can run unchanged in a Web
// Worker and in plain Node tests.
export * from "./registry";
