import postcss from "postcss";
import tw from "@tailwindcss/postcss";
import fs from "node:fs";
const input = fs.readFileSync("app/globals.css", "utf8");
const res = await postcss([tw()]).process(input, { from: "app/globals.css" });
fs.writeFileSync("./tw-before.css", res.css);
console.log("bytes:", res.css.length);
