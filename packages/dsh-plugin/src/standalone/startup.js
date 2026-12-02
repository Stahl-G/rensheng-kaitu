// The initial status can paint while the full interface downloads. Mount React only once its CSS is ready.
const stylesheet = document.createElement("link");
stylesheet.rel = "stylesheet";
stylesheet.href = "/assets/product.css";
try {
  await new Promise((loaded, failed) => {
    stylesheet.onload = loaded;
    stylesheet.onerror = failed;
    document.head.append(stylesheet);
  });
  await import("./product.js");
} catch {
  document.getElementById("root").hidden = true;
  document.getElementById("startup-error").hidden = false;
}
