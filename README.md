# kiokuflow-gdrive

kiokuflow Desktopのactive Workspace全体を、kiokuflowが利用するGoogle Driveルートと同期するPluginです。kiokuflowと同じ`_sync-meta.json`、Migration Tool token、暗号化済みrefresh tokenを使用します。

![kiokuflow Google Drive Syncの同期前画面](before_sync.png)

![Pull対象ファイルのプレビュー](pull.png)

## MarkdownとTimelineのAIマージ

Google Drive との同期で同じノートが両方で編集されていたら、どちらか一方を選ぶ前に、両方の変更を取り込んだ案を確認できます。

1. **変更を確認** を押し、競合したファイルで **マージ案を作成** を押します。
2. ローカル版とリモート版それぞれとの差分を確認し、必要ならマージ案を直接編集します。
3. **マージ案を適用** を押すと、Desktop と Drive の両方に反映されます。

![会議メモのマージ案。ローカルで指定した開始時刻とDriveで追加した資料準備の依頼を両方保持](docs/images/merge-ja.png)

*サンプルデータと模擬のAI応答を使ったDesktopプラグインの表示例です。ローカルで加えた「10時」と、Driveで加えた「資料を準備してください。」が両方残ります。* [英語の画面例](docs/images/merge-en.png)

**LLM未設定でも**、通常の同期と手動での解決は使えます。前回同期時のチェックサムと一致する版が Drive の履歴にあれば、別の行や別の投稿への変更は端末内で統合できます。同じ箇所の編集を統合するには、プラグインの `llm` 権限を許可し、Desktop 本体でモデルを設定します。AIに送信するのは編集が重なった箇所だけです。利用料が発生する場合があります。

「MarkdownのAIマージ」の初期値は **確認あり** です。**自動（変更を確認したとき）** では「変更を確認」を押したときに処理を開始し、双方の追記を組み合わせた結果とAIの案が完全に一致した場合だけ、その案を自動適用します。**オフ** にすると作成ボタンを非表示にできます。暗号化ファイル、元の版が見つからない場合、AIが必要でも使えない場合は、手動で残す版を選んでください。

**元に戻すには**、Desktop のファイル履歴または Drive の版の履歴を使います。マージ専用のバックアップファイルは作成しません。

## 動作

- 1つのDesktop Workspaceを1つのkiokuflow Driveルートへ固定して接続
- Office 文書や ZIP などの同期には Workspace のバイナリ読み出し API（`readBase64`）が必要です。送信前にファイルサイズと MD5 を照合し、読み出せない場合や内容が変わった場合は送信を中止します。
- 20 MiBを超えるファイルは、Desktopの分割読み書きAPI（`readChunk`、`writeChunks`）を使って4 MiBずつ転送します。受信時は一時保存用の空き容量が必要です。旧Desktopでは新規受信は96 MiBまで、送信は64 MiBまでです。大容量ファイルの同期には本体も更新してください。
- 確認画面を開いた後に同期対象が変わった場合は、もう一度差分を確認してください。リネーム先に別のファイルがあるときは、先に重複しない名前に変更してください。
- Workspaceのファイルツリーに表示される通常ファイルを同期
- `.git/`、`.llm-hub/`、`node_modules/`、kiokuflow system files/foldersは除外
- Pluginの設定画面から任意の除外パターンを追加設定可能（folder名末尾に`/`、`*`/`?`によるワイルドカードに対応。ローカル/Driveどちら側の対象ファイルも同期対象から外れる）
- Google Docs、Sheets、Slidesなど`application/vnd.google-apps.*`のネイティブファイルは除外（PDF、DOCX、XLSXなど実体を持つexport済みファイルは同期）
- text/binary、pathを含むflat Drive filename、renameに対応
- Pullはlocalに未Pushの変更があっても実行可能（該当ファイルはスキップして保持）
- 両側で変更されたファイルは、ファイルごとに `ローカルを保持` / `リモートを保持` で解決します。既定では同期対象外の `KiokuFlow/conflict-backups/` に退避します。
  - `ローカルを保持` では Drive 版を退避してから上書きします。同じパスのテキストは `history/files/` に差分をバックグラウンドで保存し、逆適用で元の内容を復元でき、保存が成功した場合に限り未変更の退避ファイルを削除します。バイナリや保存失敗時は退避ファイルが残ります。
  - `リモートを保持` ではローカル版を端末内に残し、Drive に送信しません。
  - `「ローカルを保持」「リモートを保持」でバックアップを作成しない` を選択すると、退避と競合解決時の差分保存を省略します。
- Driveに同じパスのファイルが複数ある場合は、`変更を確認` → `すべてのコピーを表示`で内容・更新日時・IDを確認し、`このコピーを保持`で残すコピーを選択（他のコピーはkiokuflowの`trash`へ退避。ローカルは変更せず、通常のPull/競合解決で反映）
- Pushによるremote削除はkiokuflowの`trash/`へ移動
- Pullによるlocal削除は実行前に確認
- Pull/Pushは実行前にnew、modified、deleted、conflictの対象ファイル一覧を表示
- CheckでStatus表示後、`Local changes`/`Remote changes`/`Push deletes`/`Pull deletes`のラベルをクリックすると対象ファイル一覧を表示
- Pullは最大5ファイルを並列処理し、処理件数と現在のpathを表示
- `Full pull` は確認後に Drive を正としてローカルを揃え、同期履歴を現在の Drive ID で作り直す。同じパス・MD5 のファイルは取得・再書き込みを省略し、内容が異なるファイルを上書きする。Drive にないローカルファイルは削除する。通常 Pull の競合や旧 ID の履歴をリセットしたい場合に使用

## kiokuflow側の準備

1. kiokuflowの暗号化を有効にする
2. `設定 → 同期 → 外部同期`から同期トークンを生成する
3. Desktopで同期したいWorkspaceを選択する
4. PluginのDrive Sync viewへtokenを貼り付ける
5. kiokuflowの暗号化passwordでunlockする

token生成時に`_encrypted-auth.json`がDriveへ出力されます。token自体は短時間で失効しますが、Pluginは暗号化されたrefresh tokenをPlugin storageへ保存し、以後kiokuflowのtoken refresh endpointを利用します。

## Build

```bash
npm install
npm run check
npm test
npm run build
```

GitHub Releaseにはrepository rootの`manifest.json`、build後の`main.js`、`styles.css`をassetとして添付します。tagはmanifest versionと一致する`v0.1.2`形式にしてください。
