# kiokuflow-gdrive

kiokuflow Desktopのactive Workspace全体を、kiokuflowが利用するGoogle Driveルートと同期するPluginです。kiokuflowと同じ`_sync-meta.json`、Migration Tool token、暗号化済みrefresh tokenを使用します。

![kiokuflow Google Drive Syncの同期前画面](before_sync.png)

![Pull対象ファイルのプレビュー](pull.png)

## MarkdownとTimelineのAIマージ

Desktopのプラグイン権限で `llm` を許可し、本体で利用するモデルを設定します。初期設定は `確認あり` です。競合画面で `マージ案を作成` を押すと、前回同期時のチェックサムに一致するDriveの版を探します。別の行や別の投稿への変更は端末内で統合し、競合した本文だけをDesktopで選択中のモデルに送信します。両方の原文との差分を確認し、必要なら編集して `マージ案を適用` を押してください。マージ前のローカル版はDesktopのファイル履歴、リモート版はDriveの版履歴を利用します。マージ専用のバックアップファイルは作成しません。

設定で `自動（変更を確認したとき）` を選ぶと、`変更を確認` で処理を開始します。AIの出力は双方の追記を機械的に組み合わせた結果と完全に一致した場合だけ自動適用します。暗号化ファイルや同期時の版が見つからない場合は手動で解消してください。AI利用料が発生する場合があります。無効にするには `オフ` を選んで保存してください。

## 旧 gemihub-gdrive からの移行

旧 GemiHub のサービス名変更に伴い、このプラグインも `kiokuflow-gdrive` に改名しました。接続先サービスは [kiokuflow](https://kiokuflow.net)、GitHub リポジトリは `takeshy/kiokuflow-gdrive` です。

プラグイン ID が変わるため、Desktop では別のプラグインとして扱われます。

1. 旧プラグインを無効にし、Desktop を終了する。新旧プラグインは同時に有効にしない。
2. 対象 Workspace の `.llm-hub/plugin-data/gemihub-gdrive.json` をバックアップする。
3. 同じ Drive ルート・認証先へ引き続き接続する場合は、そのファイルを `.llm-hub/plugin-data/kiokuflow-gdrive.json` へコピーする。接続情報、同期状態、除外設定を引き継げます。既存の移行先ファイルがある場合は上書きしないでください。
4. Desktop で `takeshy/kiokuflow-gdrive` の新しいリリースをインストールして有効にし、`変更を確認` で接続先と同期内容を確認する。

サービス URL・OAuth・Drive の移行で認証先、ルート、ファイル ID が変わった場合は、旧接続・同期状態をコピーせず、移行完了後の kiokuflow で新しい同期トークンを生成して接続し直してください。除外設定は別途設定し、初回の Pull/Push 前に差分を確認してください。

同期形式は維持し、共有依存ライブラリ名は `kiokuflow-sync-core` に更新しています。競合バックアップは `KiokuFlow/conflict-backups/` に保存します。同期チェック時に旧 `GemiHub/` の内容を `KiokuFlow/` へ自動移行し、同名ファイルは旧側の内容で上書きします。両フォルダは同期対象外です。差分表示設定の保存キーは維持しています。

## 動作

- 1つのDesktop Workspaceを1つのkiokuflow Driveルートへ固定して接続
- Office 文書や ZIP などの同期には Workspace のバイナリ読み出し API（`readBase64`）が必要です。送信前にファイルサイズと MD5 を照合し、読み出せない場合や内容が変わった場合は送信を中止します。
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
