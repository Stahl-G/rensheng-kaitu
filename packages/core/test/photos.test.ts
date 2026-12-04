import { mkdirSync, readFileSync, readdirSync, renameSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import {
  addPhotoBytes,
  history,
  readPhoto,
  readRecords,
  removePhoto,
  restore,
  stageUpload,
  validateWorkspace,
} from "../src/index.js";
import { freshWorkspace, tmp } from "./helpers.js";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aR1sAAAAASUVORK5CYII=",
  "base64",
);
it("拒绝非图片，不写记录或版本", async () => {
  const ws = await freshWorkspace();
  const before = await history(ws);
  await expect(
    addPhotoBytes(ws, Buffer.from("not an image"), { pose: "front", by: "user" }),
  ).rejects.toThrow();
  expect(readRecords(ws, "photo")).toEqual([]);
  expect(await history(ws)).toEqual(before);
});
it("添加照片复制原件、写合法记录和一个版本，删除后可从历史恢复", async () => {
  const ws = await freshWorkspace();
  const before = (await history(ws)).length;
  const added = await addPhotoBytes(ws, png, { pose: "front", ts: "2026-10-14T18:00:00+08:00", by: "user" });
  const file = `health/${added.record.file}`;
  expect(file.startsWith("health/files/photos/2026-10-14-")).toBe(true);
  expect(readFileSync(ws.resolve(file))).toEqual(png);
  expect(readPhoto(ws, added.record.id)).toEqual({ bytes: png, contentType: "image/png" });
  expect(readRecords(ws, "photo")).toEqual([added.record]);
  expect(validateWorkspace(ws)).toEqual([]);
  expect((await history(ws)).length).toBe(before + 1);
  await removePhoto(ws, added.record.id);
  expect(ws.exists(file)).toBe(false);
  expect(readRecords(ws, "photo")).toEqual([]);
  await restore(ws, added.version as string);
  expect(readFileSync(ws.resolve(file))).toEqual(png);
  expect(readRecords(ws, "photo")).toEqual([added.record]);
});
it("照片目录或导入暂存目录被链接到工作区外时，读写都不越界", async () => {
  const ws = await freshWorkspace();
  const added = await addPhotoBytes(ws, png, { pose: "front", by: "user" });
  const link = process.platform === "win32" ? "junction" : "dir";
  const photos = ws.resolve("health/files/photos");
  const outsidePhotos = join(tmp(), "photos");
  renameSync(photos, outsidePhotos);
  symlinkSync(outsidePhotos, photos, link);
  expect(() => readPhoto(ws, added.record.id)).toThrow("附件位置已变化");
  await expect(addPhotoBytes(ws, png, { pose: "side", by: "user" })).rejects.toThrow("附件位置已变化");
  expect(readdirSync(outsidePhotos)).toHaveLength(1);
  expect(readRecords(ws, "photo")).toEqual([added.record]);

  const uploads = ws.resolve(".kaitu/cache/uploads", { internal: true });
  const outsideUploads = tmp();
  mkdirSync(dirname(uploads), { recursive: true });
  symlinkSync(outsideUploads, uploads, link);
  expect(() => stageUpload(ws, "ics", "synthetic.ics", Buffer.from("BEGIN:VCALENDAR"))).toThrow(
    "附件位置已变化",
  );
  expect(readdirSync(outsideUploads)).toEqual([]);
});
