import { NextResponse } from "next/server";
import { importBaselineFiles, ServiceError } from "@core/services";
import { filesFromZip, type FileMap } from "@core/baseline/import";
import { handler, parseId, type Ctx } from "@/lib/api";

export const dynamic = "force-dynamic";
export const maxDuration = 300; // Vercel Hobby allows at most 300 s

/**
 * multipart/form-data: files (a .zip, or every file of an extracted folder with matching "paths"),
 * mode = new | update, label, setActive = 1|0.
 */
export const POST = handler(async (req: Request, ctx: Ctx<{ id: string }>) => {
  const id = parseId((await ctx.params).id);
  const form = await req.formData().catch(() => null);
  if (!form) throw new ServiceError("Upload a ZIP file or a folder");
  const uploads = form.getAll("files").filter((f): f is File => typeof f === "object" && "arrayBuffer" in f);
  const paths = form.getAll("paths").map(String);
  if (!uploads.length) throw new ServiceError("Upload a ZIP file or a folder");
  const files: FileMap = {};
  for (const [i, f] of uploads.entries()) {
    const data = new Uint8Array(await f.arrayBuffer());
    if (/\.zip$/i.test(f.name)) {
      try {
        Object.assign(files, filesFromZip(data));
      } catch {
        throw new ServiceError(`"${f.name}" is not a valid ZIP file`);
      }
    } else files[paths[i] || f.name] = data;
  }
  const mode = form.get("mode") === "update" ? "update" : "new";
  const result = await importBaselineFiles(id, files, { mode, label: String(form.get("label") ?? "") || null, setActive: form.get("setActive") !== "0" });
  return NextResponse.json(result, { status: 201 });
});
