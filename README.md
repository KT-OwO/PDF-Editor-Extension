# PDF Editor for Visual Studio Code

PDFを別形式へ変換せず、VS Codeのエディター内で閲覧・編集・保存するオフライン拡張機能です。文書データを外部サーバーへ送信しません。

## 主な機能

- 遅延レンダリング、連続ページ、サムネイル、ズーム、幅／ページ合わせ、ページ移動
- PDFテキストの選択・コピー・検索、既存テキストの置換・移動・サイズ／色／回転変更
- 既存画像の検出・選択・移動・差し替え・サイズ変更・削除
- テキスト、PNG/JPEG、矩形、楕円、直線、矢印、フリーハンドの追加
- ハイライト、下線、取り消し線、コメント
- AcroFormの入力、チェックボックス等の値保存
- ページ追加・削除・回転・複製、PDF結合・挿入・ページ抽出
- メタデータ編集、Undo/Redo、未保存状態、ホットイグジット・バックアップ
- VS Codeのライト／ダークテーマ、コマンドパレット、右クリックメニュー、ショートカット
- Windows、macOS、Linux対応。日本語はローカルのCJKフォントを埋め込み

## 使い方

1. PDFをクリックして `PDF Editor` で開きます。別のビューアーが既定の場合は、タブを右クリックして「エディターを再度開く」から選択します。
2. 上部のドロップダウンで選択モードを切り替えます。「文字選択モード」ではテキストをダブルクリックして、その場で編集できます。`Enter` または入力欄の外をクリックして変更を確定し、PDF プレビューに反映します。`Shift+Enter` で改行でき、`Esc` で入力を取り消せます。「図形選択モード」では図形や画像をクリックします。
3. 追加ツールを選び、ページ上の配置位置をクリックします。矩形と円・楕円は四隅のハンドルでサイズを変更でき、ハンドルにマウスを重ねると両矢印カーソルに変わります。直線と矢印は中央をドラッグして移動し、両端のハンドルで長さや向きを変更できます。
4. `Ctrl+S` / `Cmd+S` で保存します。通常のVS Code Undo/Redoと自動保存設定が機能します。

PDFの新規作成、結合、抽出、メタデータ編集はコマンドパレットで `PDF Editor` を検索してください。

## 設定

- `pdfEditor.defaultZoom`: 初期倍率
- `pdfEditor.renderQuality`: Canvas描画密度
- `pdfEditor.showThumbnails`: サムネイルの初期表示
- `pdfEditor.locale`: `auto` / `en` / `ja`
- `pdfEditor.maxFileSizeMB`: 大容量ファイル警告の閾値
- `pdfEditor.backupEnabled`: 未保存編集のバックアップ

## セキュリティと制約

Webviewには厳格なCSPを設定し、PDF内JavaScriptと外部リンクを実行しません。主要機能にネットワーク接続は不要です。

現在のpdf-libアダプターは、既存コンテンツの変更を置換コンテンツとしてページへフラット化します。見た目と一般ビューアーでの互換性を重視した方式で、機密情報の完全削除（墨消し）ではありません。任意のPDF内部命令を完全に書き換える機能、OCR、暗号化PDF、電子署名維持、段落リフローは対象外です。詳細は [要件対応表](docs/REQUIREMENTS.md) と [アーキテクチャ](docs/ARCHITECTURE.md) を参照してください。

## 開発

```sh
npm install
npm run check
npm test
npm run compile
```

VS Codeでこのフォルダーを開き、`F5` で Extension Development Host を起動します。VSIXは `npm run package` で生成できます。

## ライセンス

MIT。依存ライブラリのライセンスは [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) に記載しています。
