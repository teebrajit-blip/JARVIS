// @jervis/geometry — pure geometry.
//
// The object registry (types, defaults, capabilities) arrived in phase 2 so the
// command grammar and the action engine could share one vocabulary. Phase 3
// adds pure mesh generators, topology, diagonals and measurements. This package
// must never import React, Three.js or touch the DOM, so it can run unchanged
// in a Web Worker and in plain Node tests.
export * from "./exporters";
export * from "./generators";
export * from "./measurement";
export * from "./mesh";
export * from "./objects";
export * from "./registry";
export * from "./section";
