import { useEffect, useState } from "react";
import styles from "./MediaPreview.module.css";
import css from "./Prototype.module.css";
import { useT } from "./i18n.js";

export interface MediaServices {
  loadMediaImage: (reference: string) => Promise<string | null>;
  loadMediaLocation: () => Promise<string>;
  selectMediaLibrary: (folder: string) => Promise<string>;
}

export function MediaPreview({
  content,
  attachment,
  load,
}: {
  content: string;
  attachment?: string;
  load: MediaServices["loadMediaImage"];
}) {
  const t = useT();
  const references = [
    ...new Set([
      ...(attachment?.startsWith("media:") ? [attachment] : []),
      ...Array.from(
        content.matchAll(/!\[[^\]\n]*\]\((media:(?:[^()\n]|\([^()\n]*\))+)\)/g),
        (match) => match[1] as string,
      ),
      ...Array.from(
        content.matchAll(/^attachment:\s*["']?(media:[^\r\n]+?)["']?\s*$/gm),
        (match) => match[1] as string,
      ),
    ]),
  ];
  const [selected, setSelected] = useState<string>();
  const reference = selected && references.includes(selected) ? selected : references[0];
  const [image, setImage] = useState<{ reference: string; src: string | null }>();
  useEffect(() => {
    let active = true;
    setImage(undefined);
    if (reference)
      void load(reference).then(
        (src) => {
          if (active) setImage({ reference, src });
        },
        () => {
          if (active) setImage({ reference, src: null });
        },
      );
    return () => {
      active = false;
    };
  }, [reference, load]);
  if (!reference) return null;
  const ready = image?.reference === reference;
  const filename = reference.slice("media:".length).split("/").at(-1) || reference;
  return (
    <section className={styles.preview} aria-label={t("照片", "Photos")}>
      {references.length > 1 && (
        <div className={styles.choices}>
          {references.map((value, index) => (
            <button
              type="button"
              className={css.link}
              key={value}
              aria-pressed={reference === value}
              onClick={() => setSelected(value)}
            >
              {t(`照片 ${index + 1}`, `Photo ${index + 1}`)}
            </button>
          ))}
        </div>
      )}
      <figure>
        {ready && image.src ? (
          <img src={image.src} alt={filename} onError={() => setImage({ reference, src: null })} />
        ) : (
          <output>
            {!ready
              ? t("正在读取照片…", "Loading photo…")
              : /\.(heic|heif)$/i.test(reference)
                ? t(
                    "无法预览此照片。请用支持 HEIC 或 HEIF 的应用打开。",
                    "Preview unavailable. Open the photo in an app that supports HEIC or HEIF.",
                  )
                : t(
                    "照片未找到或无法预览。请在设置 → 存放位置核对媒体库，并确认照片已下载。",
                    "Photo missing or unavailable. Check the media library in Settings → Location and make sure the photo is downloaded.",
                  )}
          </output>
        )}
        <details className={css.small}>
          <summary>{filename}</summary>
          <code>{reference}</code>
        </details>
      </figure>
    </section>
  );
}

export function MediaLocation(
  props: Pick<MediaServices, "loadMediaLocation" | "selectMediaLibrary"> & {
    pickStorageFolder: () => Promise<string | null>;
  },
) {
  const t = useT();
  const [location, setLocation] = useState("");
  const [error, setError] = useState<"load" | "select" | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    void props.loadMediaLocation().then(
      (value) => {
        if (active) setLocation(value);
      },
      () => {
        if (active) setError("load");
      },
    );
    return () => {
      active = false;
    };
  }, [props.loadMediaLocation]);
  return (
    <div className={`${css.card} ${styles.location}`}>
      <h2 className={css.eyebrow}>{t("媒体库", "Media library")}</h2>
      <p className={styles.path}>
        {location
          ? location.split(/[\\/]/).filter(Boolean).at(-1) || t("已选择文件夹", "Folder selected")
          : error
            ? t("媒体库位置暂不可用", "Media library location unavailable")
            : t("正在读取媒体库位置…", "Loading media library location…")}
      </p>
      <p className={css.small}>
        {t(
          "更换媒体库只影响这台电脑，原件不会移动。",
          "Changing this computer’s media folder leaves the originals in place.",
        )}
      </p>
      {error && (
        <p role="alert">
          {error === "load"
            ? t("暂时无法读取媒体库位置，请重试。", "Unable to load the media library location. Try again.")
            : t(
                "未能选择媒体库，请选择工作区和 Git 仓库以外的可用文件夹后重试。",
                "Unable to select the media library. Choose an available folder outside your workspace and Git repositories, then try again.",
              )}
        </p>
      )}
      <button
        type="button"
        className={`${css.btn} ${css["btn-quiet"]}`}
        disabled={busy}
        onClick={() => {
          setBusy(true);
          setError(null);
          void (async () => {
            const folder = await props.pickStorageFolder();
            if (folder) setLocation(await props.selectMediaLibrary(folder));
          })()
            .catch(() => setError("select"))
            .finally(() => setBusy(false));
        }}
      >
        {busy ? t("正在选择…", "Choosing…") : t("选择媒体库…", "Choose media library…")}
      </button>
    </div>
  );
}
