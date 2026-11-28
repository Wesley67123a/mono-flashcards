# `decks/` — 在這裡上傳你的 Flashcards

直接透過 GitHub 網頁版點擊 **Add file → Upload files** 或 **Create new file**，把記憶卡檔案放到這個資料夾（支援建立子資料夾分類），GitHub Actions 會自動更新索引並部署網站；你也可以在網頁點 **「同步 GitHub」** 立即載入。

## 支援檔案格式

1. **Word 文件 (`.docx`)** — 原生支援雙欄問答表格，並自動偵測表格上方的章節標題（如 `Ch. 1 ...`、`Ch. 2 ...`）產生頂部章節篩選選單！
2. **Markdown (`.md`)** — 支援以下任一寫法：
   - `Q:` / `A:` 區塊（可選 `H:` 提示、`T:` 標籤，以 `---` 分隔）
   - `## 問題` 標題搭配下方答案
   - Markdown 表格 `| 問題 | 答案 | 提示 |`
   - 單行 `問題 :: 答案`
3. **CSV / TSV (`.csv`, `.tsv`)** — 相容 Excel、Google Sheets、Anki、Quizlet 匯出。
4. **純文字 (`.txt`)** — 支援 Tab 分隔、`::` 分隔或 `Q:`/`A:` 區塊。
5. **JSON (`.json`)** — `{ "title": "...", "cards": [{ "front": "...", "back": "...", "hint": "...", "tags": [] }] }`。

> 本資料夾內的 `README.md` 與 `manifest.json` 會自動忽略，不會被當作記憶卡讀取。範例檔案位於 [`examples/`](./examples)。
