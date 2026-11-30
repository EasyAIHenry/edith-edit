import test from "node:test";
import assert from "node:assert/strict";
import { checkCube, cameraOf, matchLook, LOOK_NAME } from "../server/looks.mjs";
import { liftFilter, balanceGamma } from "../server/look.mjs";

const cube = (n, extra = "") => `# made for a test\nTITLE "Test"\nLUT_3D_SIZE ${n}\nDOMAIN_MIN 0 0 0\nDOMAIN_MAX 1 1 1\n${extra}${Array.from({ length: n ** 3 }, (_, i) => `${(i % n) / (n - 1)} 0.5 1`).join("\r\n")}\n`;

test("a plain 3D LUT is accepted, whatever its line ends", () => {
  assert.deepEqual(checkCube(cube(2)), { ok: true, size: 2, reason: "" });
  assert.equal(checkCube(cube(3).replace(/\n/g, "\r")).ok, true);
});

test("a file that is not a LUT, or a broken one, is refused with a reason", () => {
  assert.equal(checkCube("hello world").ok, false);
  assert.equal(checkCube(cube(2) + "0 0 0\n").ok, false, "one row too many");
  assert.equal(checkCube(cube(2, "movie=/etc/passwd\n")).ok, false, "a line that is not part of a LUT");
  assert.equal(checkCube("LUT_1D_SIZE 4\n0 0 0\n").ok, false, "1D LUTs are not used");
  assert.equal(checkCube("LUT_3D_SIZE 999\n").ok, false);
});

test("a look's name can never be a path or carry filter characters", () => {
  for (const ok of ["DJI Osmo Pocket 3 D-Log M to Rec.709.cube", "Sony s709 (v2).cube"]) assert.ok(LOOK_NAME.test(ok), ok);
  for (const bad of ["../x.cube", "a/b.cube", "x'y.cube", "x:y.cube", "x,y.cube", "x;y.cube", ".hidden.cube", "x.txt", "x[0].cube"]) assert.ok(!LOOK_NAME.test(bad), bad);
});

test("the camera is read from what the file says about itself", () => {
  assert.equal(cameraOf({ handlers: ["VideoHandler", "SoundHandler", "CAM meta", "CAM dbgi"], name: "DJI_20261120173620_0018_D.MP4" }).maker, "dji");
  assert.equal(cameraOf({ name: "DJI_0001.MP4" }).maker, "dji");
  assert.equal(cameraOf({ tags: { "com.apple.quicktime.make": "Apple", "com.apple.quicktime.model": "iPhone 17 Pro" } }).maker, "apple");
  assert.equal(cameraOf({ tags: { "com.apple.quicktime.model": "iPhone 17 Pro", "com.apple.quicktime.make": "Apple" } }).model, "iPhone 17 Pro");
  assert.equal(cameraOf({ brand: "XAVC", handlers: ["Video Media Handler"] }).maker, "sony");
  assert.equal(cameraOf({ tags: { encoder: "Insta360 Ace Pro 2" } }).maker, "insta360");
  assert.equal(cameraOf({ tags: { encoder: "Lavf60.3.100" }, name: "holiday.mp4" }).maker, null);
  assert.equal(cameraOf({ transfer: "arib-std-b67" }).hdr, true);
});

test("the look that fits the camera is picked, and the model breaks a tie", () => {
  const looks = [{ name: "DJI Mavic 3 D-Log M to Rec.709.cube", maker: "dji" }, { name: "DJI Osmo Pocket 3 D-Log M to Rec.709.cube", maker: "dji" }, { name: "Insta360 Ace Pro 2 I-Log to Rec.709.cube", maker: "insta360" }];
  assert.equal(matchLook({ maker: "insta360" }, looks), "Insta360 Ace Pro 2 I-Log to Rec.709.cube");
  assert.equal(matchLook({ maker: "dji", model: "Osmo Pocket 3" }, looks), "DJI Osmo Pocket 3 D-Log M to Rec.709.cube");
  assert.equal(matchLook({ maker: "sony" }, looks), null);
  assert.equal(matchLook({ maker: null }, looks), null);
});

test("the lift after a look can only brighten, is capped, and is skipped when not needed", () => {
  assert.equal(liftFilter(1), "");
  assert.match(liftFilter(1.35), /^lutyuv=y='clip\(minval\+\(maxval-minval\)\*pow\(/);
  assert.equal(liftFilter(9), liftFilter(1.6), "capped");
  assert.equal(liftFilter("x; movie=/etc/passwd"), "", "text never reaches the filter");
  assert.equal(balanceGamma({ yAvg: 90 }, { yAvg: 120 }), 1, "bright enough already");
  const g = balanceGamma({ yAvg: 92 }, { yAvg: 78 });
  assert.ok(g > 1 && g <= 1.6, String(g));
});
