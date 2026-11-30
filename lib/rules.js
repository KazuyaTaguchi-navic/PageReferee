// 比較ルールエンジン（プレーンスクリプト。content.js から window.HinbanReferee.rules として利用する）
(function (global) {
  "use strict";

  // PC版/スマホ版の内容比較用: HTMLタグ・エンティティを除いた「見た目のテキスト」だけを
  // 取り出す。PC版とスマホ版はリンクの貼り方等HTMLの書き方自体は違ってもよいが、表示したい
  // 内容（車種名・型式・年式・注意書き等）は同じになるはずなので、タグを無視して比較する。
  function stripHtmlTags(html) {
    if (!html) return "";
    return String(html)
      .replace(/<[^>]*>/g, " ")
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'")
      .replace(/\s+/g, " ")
      .trim();
  }

  // PC版はテーブル、スマホ版は箇条書き（■・《》・：などの記号付き）で同じ内容を書く運用の
  // ため、記号や語順（テーブルは見出し→値の順に並ぶがスマホは見出し：値の対で並ぶ、等）が
  // 違うだけで実際の内容は同じ、というケースが多い。そのため文字列としての完全一致ではなく、
  // 装飾記号を無視して単語単位に分解し、「同じ単語が両方にあるか」の集合として比較する。
  const DECORATIVE_SYMBOLS_RE = /[■□●○◆◇▲△▽▼★☆※《》〈〉「」『』【】：:]/g;
  // 丸括弧も区切りにする（PCの表の見出し「リア<br>(kgf/mm)」とスマホの「リア(kgf/mm)」のように、
  // 括弧の直前で改行するかどうかの書き方の違いを、単語の違いとして扱わないため）。
  const TEXT_TOKEN_SPLIT_RE = /[\s、,，。.\/／～~・()（）]+/;

  // text中の単語を「正規化キー→元の表記」のMapにする（表示用に元の表記を残しつつ、
  // 大文字小文字・全角半角の違いなどは正規化キー側で吸収して比較する）。
  function buildTextTokenMap(text) {
    const map = new Map();
    String(text)
      .replace(DECORATIVE_SYMBOLS_RE, " ")
      .split(TEXT_TOKEN_SPLIT_RE)
      .forEach((raw) => {
        const trimmed = raw.trim();
        if (!trimmed) return;
        const norm = normalizeForCompare(trimmed);
        if (norm && !map.has(norm)) map.set(norm, trimmed);
      });
    return map;
  }

  // 説明文全体を比較すると、ページごとに書き方の違う長い宣伝文・スペック表がノイズとして
  // 大量に引っかかり、判断が難しい差分ばかりになる。実際にコピー元から更新し忘れやすいのは
  // 「品番・型式・年式」が入った適合車両情報欄と「※〜」の注意書きなので、比較対象をその
  // 2箇所だけに絞り込む。
  // PC版は「適合車両情報」、スマホ版は「適合情報」のように、同じ欄でもテンプレートにより
  // 見出しの表記が微妙に違う（車両/車種の有無等）ため、両方拾えるよう複数パターンを許容する。
  const FITMENT_HEADING_WORDS = ["適合車両情報", "適合車種情報", "適合情報", "適合車種"];
  const FITMENT_HEADING_RE = new RegExp(`(${FITMENT_HEADING_WORDS.join("|")})`);
  // 見出しの後、テーブル/箇条書き1ブロック分だけを拾う目安の文字数（保険的な上限）。
  // 「※」の注意書きは実物では常に適合車両情報テーブル/箇条書きの直後に始まり、
  // window外でも別途extractCautionLinesで拾うため、windowは最初の「※」が出てくる
  // 手前までで打ち切る（テーブル/箇条書き形式の違いに影響されず、次の別セクション
  // 〈対応可能シート表等〉まで拾ってしまうのを避けられる）。「※」が見つからない場合の
  // 保険として文字数上限も設ける。
  // 「※」が見つからない場合の上限はFITMENT_WINDOW_SIZE（700文字）。「※」が見つかる場合は「※」の手前までが
  // 適合情報なので、上限はずっと大きい値にする。適合する車種が多い商品（13車種で、スマホ版は約780文字）では、
  // スマホ版は「車種：」「型式：」などのラベルが付く分だけPC版より長くなり、700文字で切ると、スマホ版だけ表の途中で
  // 切れて、切れた後ろの車種・型式がすべて「PC版にしかない語」として誤って指摘されていた。
  const FITMENT_WINDOW_SIZE = 700;
  const FITMENT_WINDOW_SIZE_WITH_NOTE = 4000;

  // PC版のテーブルは列幅が狭いため、見出しセル内で「<b>アタッチメント<br>取付可能寸法</b>」
  // のように<br>で見出しラベルを折り返し表示することが多いが、スマホ版の同じラベルは
  // 「アタッチメント取付可能寸法」と1行で（<br>なしで）書かれる。stripHtmlTagsは<br>を
  // 単語の区切り（半角スペース）に変換するため、このままだとPC版だけラベルが2語に
  // 分かれてしまい、内容は同じなのに差分として誤検知していた（ページ作成担当者からの
  // フィードバックより）。<b>タグの中の<br>に限り区切りなしで連結することで、見出しラベルの
  // 折り返しを無視できるようにする（<b>の外側、値と値の間の改行などは従来通り区切りとして扱う）。
  // ただし値セル（例:「約89.0cm（フロント側）<br>約81.5cm（リア側）」）まで<b>で囲まれている
  // テンプレートもあり、そこまで連結してしまうと本来別々であるべき値同士が結合され、
  // 「0cm（フロント側）約81」のような数値の断片が誤って生まれてしまう。見出しラベルは
  // 数字を含まないのに対し値は数字を含むことを手がかりに、数字を含む（＝値と判断できる）
  // ブロックは対象から除外する。
  function mergeBoldLineBreaks(html) {
    if (!html) return "";
    return String(html).replace(/<b[^>]*>[\s\S]*?<\/b>/gi, (boldBlock) => {
      if (/\d/.test(boldBlock)) return boldBlock;
      return boldBlock.replace(/<br\s*\/?>/gi, "");
    });
  }

  // テンプレートによっては、上のmergeBoldLineBreaksが対象とする<b>タグではなく、
  // 素の<td>/<th>セル内で直接<br>を使って見出しラベルを折り返し表示することがある
  // （例:「<td>最大積載<br>重量(kg)</td>」）。考え方はmergeBoldLineBreaksと同じで、
  // 数字を含まない（＝見出しラベルと判断できる）セルに限り内部の<br>を区切りなしで
  // 連結する（値セルまで連結して数値が分断されてしまうのを防ぐため）。
  function mergeCellLineBreaks(html) {
    if (!html) return "";
    return String(html).replace(/<(td|th)[^>]*>[\s\S]*?<\/\1>/gi, (cell) => {
      if (/\d/.test(cell)) return cell;
      return cell.replace(/<br\s*\/?>/gi, "");
    });
  }

  // テンプレートによっては「<b>■適合情報</b>」「<b>■装着データ</b>」「<b>■注記</b>」のように、
  // スマホ版側の各セクションに「■見出し」形式の小見出しを入れる運用になっている。PC版の
  // テーブルにはこのような見出し自体は存在しないため、比較するとスマホ側にしかない語として
  // 毎回誤検知してしまう。見出しの中身（実際のデータ）は見出しの後ろの行で既に比較している
  // ため、「■」で始まる小見出し（<b>■◯◯</b>）はまるごと比較対象から除外する
  // （ページ作成担当者からのフィードバックより）。
  function removeBulletHeadings(html) {
    if (!html) return "";
    return String(html).replace(/<b[^>]*>\s*■([^<]*)<\/b>/gi, (whole, headingText) => {
      // 「■適合情報」等、extractFitmentWindowが窓の起点として検索する見出しまで消して
      // しまうと、見出し自体が見つからずスマホ側の窓が丸ごと空になってしまう。この見出しは
      // 元々見出しの後ろだけを取り出す仕組みで比較対象からは除かれるので、ここでは「■」と
      // 太字だけ外してテキストとして残す。それ以外の小見出し（■装着データ・■注記等）は、
      // 内容比較の上では無関係な構造上のラベルのためまるごと除去する。
      if (FITMENT_HEADING_RE.test(headingText)) return headingText;
      return "";
    });
  }

  // mergeBreaks=falseのときは、見出しラベル内の<br>を連結せず単語の区切りとして扱う（「バネレート
  // <br>フロント/リア」のようにラベルと「フロント/リア」を<br>で並べ、スマホ側は「バネレート フロント/
  // リア」と半角スペースで書くテンプレート向け。どちらの書き方かはページごとに違うので、
  // 比較する側で両方試して食い違いの少ない方を採用する）。
  function extractFitmentWindow(html, mergeBreaks = true) {
    if (!html) return "";
    // 生のHTMLのまま固定文字数で窓を切り出すと、タグの途中（例:
    // 「<div style="width: 100%; font-size: 10pt; text-align: left;">」の閉じ`>`の
    // 手前）で文字列が途切れることがある。そうなるとstripHtmlTagsの
    // `/<[^>]*>/g`が対応する`>`を見つけられず、タグの断片がそのまま比較対象の
    // 文字列として残ってしまい、PC/スマホで無関係な差分として誤検知していた
    // （2026年8月のフィードバックより）。タグを除去した後のプレーンテキストに
    // 対して見出し検索・窓の切り出しを行うことで、この途中切れを起こさないようにする。
    const withoutHeadings = removeBulletHeadings(html);
    const plain = stripHtmlTags(mergeBreaks ? mergeBoldLineBreaks(mergeCellLineBreaks(withoutHeadings)) : withoutHeadings);
    const m = plain.match(FITMENT_HEADING_RE);
    if (!m) return "";
    // 見出し自体の表記（「適合車両情報」「適合情報」等）はPC/スマホで揺れがちで、
    // 内容の違いとしては無関係なので比較対象からは除き、見出しの後ろだけを取り出す。
    const rest = plain.slice(m.index + m[0].length);
    const noteIdx = rest.search(/※/);
    const cut = noteIdx === -1 ? FITMENT_WINDOW_SIZE : Math.min(noteIdx, FITMENT_WINDOW_SIZE_WITH_NOTE);
    return rest.slice(0, cut);
  }

  // 行区切り（<br>タグ、またはテキストエリア内に直接入っている改行）ごとに分割し、
  // 「※」で始まる注意書きの行だけを抜き出す
  function extractCautionLines(html) {
    if (!html) return "";
    return String(html)
      .replace(/<br\s*\/?>/gi, "\n")
      .split(/\r?\n/)
      .map((line) => stripHtmlTags(line))
      .filter((line) => line.startsWith("※"))
      // 楽天のPC用販売説明文のテンプレートは「※画像は全てイメージです。」、スマホ用は「※画像はイメージ
      // です。」と書く。意味は同じ注意書きなので、「全て」の有無で差分として指摘しないよう揃える。
      .map((line) => line.replace(/画像は(?:全て|すべて)/g, "画像は"))
      .join("\n");
  }

  // PC版/スマホ版の比較対象を「適合車両情報欄＋※注意書き」だけに絞り込んで連結する
  function extractRelevantMismatchText(html, mergeBreaks = true) {
    const fitment = extractFitmentWindow(html, mergeBreaks);
    const caution = extractCautionLines(html);
    return [fitment, caution].filter(Boolean).join("\n");
  }

  function truncateForDisplay(text, maxLen) {
    if (!text) return "(空欄)";
    return text.length > maxLen ? text.slice(0, maxLen) + "…" : text;
  }

  // タグ候補の絞り込み用: ★リストの「カテゴリ」列の値ごとに、商品名・説明文でよく使われる
  // キーワードを対応付ける（自作の簡易辞書。APIなしのローカル推定のため、完全網羅は狙わない）。
  // 商品名等にこのキーワードが含まれていれば、そのカテゴリのタグを「近い候補」として優先する。
  const CATEGORY_KEYWORDS = {
    ルーフキャリア: ["ルーフキャリア", "ルーフラック", "ルーフレール", "キャリア"],
    ワイパー: ["ワイパー"],
    外装用品: ["外装", "エアロ", "バンパー", "ミラー", "フェンダー", "グリル", "スポイラー", "マフラー", "リアゲート", "ボンネット"],
    "ナビ・オーディオ": ["ナビ", "オーディオ", "スピーカー", "モニター", "デッキ", "オーディオレス"],
    内装用品: ["内装", "シートレール", "シートカバー", "シート", "フロアマット", "パネル", "ステアリング", "ハンドル", "コンソール"],
    ボディ補強: ["補強", "タワーバー", "ロールバー", "ブレース", "スタビライザー"],
    足回り: ["足回り", "サスペンション", "ショック", "スプリング", "アーム", "車高調", "ブッシュ"],
    ブレーキ: ["ブレーキ", "パッド", "ローター", "キャリパー", "ディスク"],
    エンジン: ["エンジン", "ピストン", "タービン", "マニホールド", "プラグ", "ベルト"],
    エアコンフィルター: ["エアコンフィルター", "エアコン"],
    オイル: ["オイルフィルター", "オイルパン", "オイル"],
  };

  // textの中にCATEGORY_KEYWORDSのキーワードが含まれていればそのカテゴリ名を返す（優先順に判定）
  function guessCategoryFromText(haystack) {
    for (const category of Object.keys(CATEGORY_KEYWORDS)) {
      for (const kw of CATEGORY_KEYWORDS[category]) {
        if (haystack.includes(kw.toLowerCase())) return category;
      }
    }
    return null;
  }

  // サイトカテゴリの選択ミス検知用: 商品名によく出るが互いに矛盾する「商品タイプ」の
  // キーワードグループ。同じグループ内の別キーワードがサイトカテゴリ側に入っていれば、
  // コピー元テンプレートのカテゴリを消し忘れている等の選択ミスの可能性が高い。
  // グループ内のどれとも一致しない場合は判定材料が無いのでスルーする（誤検知回避のため）。
  // 他の商品ジャンルでも同様のミスが見つかれば、ここにグループを追加していく想定。
  const PRODUCT_TYPE_KEYWORD_GROUPS = [
    ["フルバケット", "セミバケット", "ノーマルシート", "リクライニング"], // シートレール等のシート形状
  ];

  // 商品名テキストの中の商品タイプキーワードと、サイトカテゴリテキストの中の別キーワードが
  // 矛盾していないか調べる。戻り値: { nameKeyword, categoryKeyword } か、矛盾なしならnull。
  function findProductTypeKeywordConflict(nameText, categoryText) {
    for (const group of PRODUCT_TYPE_KEYWORD_GROUPS) {
      const nameKeyword = group.find((kw) => nameText.includes(kw.toLowerCase()));
      if (!nameKeyword) continue;
      if (categoryText.includes(nameKeyword.toLowerCase())) continue; // 一致しているのでOK
      const conflictKeyword = group.find((kw) => kw !== nameKeyword && categoryText.includes(kw.toLowerCase()));
      if (conflictKeyword) return { nameKeyword, categoryKeyword: conflictKeyword };
    }
    return null;
  }

  // BRIDEのシートレールのタイプ記号（https://brideseats.com/seatrail/ の一覧、2026-10-23時点）。
  // シートレールのメーカー品番は「車種コード＋タイプ記号」（例: N112BT＝BTタイプ）。
  // HRタイプのように品番の末尾がタイプ記号にならないもの（T407H1）もあるため、末尾がこの一覧に
  // ある場合だけメーカー品番からタイプを判断する。
  const BRIDE_RAIL_TYPES = {
    フルバケット: ["LF", "FO", "FB", "FK", "FG", "BG", "BT", "IG", "LG", "FT", "XL", "ZF", "FX", "HR"],
    リクライニング: ["LR", "RO", "RB", "RK", "MO", "MB", "MK", "LY", "LZ", "YZ", "MZ", "LB", "XR"],
  };
  const BRIDE_SEAT_LABELS = { フルバケット: "フルバケットシート用", リクライニング: "リクライニングシート用" };
  // サイトカテゴリ側でそのシート形状を表す語（リクライニングシート用のレールはセミバケットシートにも
  // 使うため、「セミバケット」はリクライニング側として扱う）
  const BRIDE_SEAT_KEYWORDS = { フルバケット: ["フルバケット"], リクライニング: ["リクライニング", "セミバケット"] };

  function brideRailSeatKind(code) {
    return Object.keys(BRIDE_RAIL_TYPES).find((kind) => BRIDE_RAIL_TYPES[kind].includes(code)) || null;
  }

  const TYPE_CODE_PATTERN = "[A-Z0-9][A-Z0-9\\-]{0,9}";
  const GLUED_CODE_TYPE_RE = new RegExp(`^(.*?)(${TYPE_CODE_PATTERN})タイプ$`);
  const GLUED_TYPE_CODE_RE = new RegExp(`^(.*?)タイプ(${TYPE_CODE_PATTERN})$`);
  const BARE_CODE_RE = new RegExp(`^${TYPE_CODE_PATTERN}$`);
  // サイトカテゴリの1階層がタイプの表記だけでできているもの（「BGタイプ」「タイプRS」「LSD タイプRS」等）。
  // 「シビックタイプR」のような車種名の階層を拾わないよう、前に語がある場合はスペースで区切られたものに限る。
  const CATEGORY_CODE_TYPE_RE = new RegExp(`^(?:\\S.*?\\s+)?(${TYPE_CODE_PATTERN})\\s*タイプ$`);
  const CATEGORY_TYPE_CODE_RE = new RegExp(`^(?:\\S.*?\\s+)?タイプ\\s*(${TYPE_CODE_PATTERN})$`);

  function trimSymbols(word) {
    return word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
  }

  // 商品名・管理表のシリーズ等から「BGタイプ」「タイプRS」「タイプ RS」のような商品タイプの表記を取り出す。
  // 戻り値: [{ code: "BG", expr: "BGタイプ", words: ["シートレール"] }]
  // wordsは表記の直前の語（何のタイプかの手がかり）。サイトカテゴリと関係があるかの判定に使う。
  function extractTypeExpressions(text) {
    const tokens = normalizeText(text)
      .toUpperCase()
      .split(/[\s/／]+/)
      .map(trimSymbols)
      .filter(Boolean);
    const found = [];
    const add = (code, expr, word) => {
      const w = trimSymbols(word || "");
      if (w) found.push({ code, expr, words: [w] });
    };
    tokens.forEach((token, i) => {
      const prev = tokens[i - 1] || "";
      let m = token.match(GLUED_CODE_TYPE_RE);
      if (m) return add(m[2], `${m[2]}タイプ`, trimSymbols(m[1]) || prev);
      m = token.match(GLUED_TYPE_CODE_RE);
      if (m) return add(m[2], `タイプ${m[2]}`, trimSymbols(m[1]) || prev);
      if (token !== "タイプ") return;
      const next = tokens[i + 1] || "";
      if (BARE_CODE_RE.test(next)) return add(next, `タイプ${next}`, prev);
      if (BARE_CODE_RE.test(prev)) return add(prev, `${prev}タイプ`, tokens[i - 2]);
    });
    return found;
  }

  // サイトカテゴリ（「≫」区切りの階層）を、タイプ表記の階層（types）とそれ以外の階層に分ける。
  // othersは比較用の大文字表記、otherTextsは表示用の元の表記。
  function splitCategoryPath(path) {
    const segments = normalizeText(path)
      .split(/[≫»]/)
      .map((s) => s.replace(/\s+/g, " ").trim())
      .filter(Boolean);
    const types = [];
    const others = [];
    const otherTexts = [];
    segments.forEach((segment) => {
      const upper = segment.toUpperCase();
      const m = upper.match(CATEGORY_CODE_TYPE_RE) || upper.match(CATEGORY_TYPE_CODE_RE);
      if (m) {
        types.push({ code: m[1], expr: segment });
      } else {
        others.push(upper);
        otherTexts.push(segment);
      }
    });
    return { types, others, otherTexts };
  }

  // 環境依存文字（機種依存文字）の判定。Shift_JIS（CP932）の文字の表を一度だけ作り、次のものを
  // 環境依存文字とする（する蔵からYahoo!へのデータはShift_JISで出力され、モールの出品前チェックでも
  // 引っかかるため）。
  //  ・NEC特殊文字（13区：①、Ⅰ、㈱、㎜等）・NEC選定IBM拡張文字（89〜92区）・外字（95〜114区）・
  //    IBM拡張文字（115〜119区）。ただしJIS第1・第2水準と同じ文字（≒、∵等）は除く
  //  ・Shift_JISで表せない文字（絵文字、™、Mac等で入力される〜（波ダッシュ）・−（マイナス）等）
  //  ・WindowsとMacで別の文字になる記号のうち、―（ダッシュ）・∥・￠・￡・￢（「フォレスタ―」の「―」が
  //    出品前のチェックで環境依存文字として指摘された）
  // ～（全角チルダ）・－（全角マイナス）も同じ種類の記号だが、普段から入力され、出品中の商品名でも
  // 使われている（2026-10-07のYahoo!データで商品名に～が14件）ため対象外。半角カナも対象外
  // （商品名略称で使う運用のため）。
  const WINDOWS_ONLY_SYMBOLS = new Set(["―", "∥", "￠", "￡", "￢"]);
  const ENV_CHAR_DESCRIPTIONS = {
    "―": "ダッシュ記号", // ―
    "—": "ダッシュ記号", // —
    "−": "マイナス記号", // −
    "〜": "波ダッシュ", // 〜
    "∥": "平行記号", // ∥
    "‖": "二重縦線", // ‖
    "​": "ゼロ幅スペース。見えない文字", // ZERO WIDTH SPACE
    "﻿": "見えない文字", // BOM
  };
  const LONG_VOWEL_LOOKALIKES = new Set(["―", "—", "−"]);
  let jisStandardChars = null;

  // JIS第1・第2水準（1〜8区・16〜84区）の文字の集合。TextDecoderでShift_JISの全コードを読んで作る。
  // TextDecoderがShift_JISを扱えない環境では作れないためnullを返す（その場合は下の範囲指定だけで判定する）。
  function getJisStandardChars() {
    if (jisStandardChars !== null) return jisStandardChars || null;
    try {
      const decoder = new TextDecoder("shift_jis");
      const chars = new Set();
      const leads = [];
      for (let b = 0x81; b <= 0x9f; b++) leads.push(b);
      for (let b = 0xe0; b <= 0xfc; b++) leads.push(b);
      leads.forEach((lead) => {
        for (let trail = 0x40; trail <= 0xfc; trail++) {
          if (trail === 0x7f) continue;
          const row = (lead <= 0x9f ? lead - 0x81 : lead - 0xc1) * 2 + 1 + (trail >= 0x9f ? 1 : 0);
          if (!((row >= 1 && row <= 8) || (row >= 16 && row <= 84))) continue;
          const ch = decoder.decode(new Uint8Array([lead, trail]));
          if (ch.length === 1 && ch !== "�") chars.add(ch);
        }
      });
      jisStandardChars = chars;
    } catch (err) {
      console.warn("[ページレフェリー] Shift_JISの文字表を作れなかったため、環境依存文字は主なものだけ判定します", err);
      jisStandardChars = false;
    }
    return jisStandardChars || null;
  }

  // 文字表が作れない場合の代わり: 代表的な環境依存文字（丸数字・ローマ数字・囲み文字・単位記号・
  // №・℡・ℓ・™・©・®・Mac等で入力される—‖−〜・見えない文字・IBM拡張漢字・絵文字）
  const ENV_CHAR_FALLBACK_RE =
    /[①-⓿Ⅰ-ⅿ㈀-㏿№℡ℓ™©®—‖−〜​﻿﨎-鶴]|[\u{1f000}-\u{1faff}]/u;

  function isEnvironmentDependentChar(ch) {
    const cp = ch.codePointAt(0);
    if (cp < 0x80) return false;
    if (cp >= 0xff61 && cp <= 0xff9f) return false; // 半角カナ
    if (WINDOWS_ONLY_SYMBOLS.has(ch)) return true;
    const standard = getJisStandardChars();
    if (!standard) return ENV_CHAR_FALLBACK_RE.test(ch);
    return !standard.has(ch);
  }

  // text中の環境依存文字を、文字ごとに最初の出現箇所の前後と一緒に返す。
  // 戻り値: [{ ch, context: "…スバル フォレスタ―…", afterKatakana: true }]
  function findEnvironmentDependentChars(text) {
    const found = new Map();
    const chars = Array.from(text);
    chars.forEach((ch, i) => {
      if (found.has(ch) || !isEnvironmentDependentChar(ch)) return;
      const before = chars.slice(Math.max(0, i - 8), i).join("");
      const after = chars.slice(i + 1, i + 5).join("");
      found.set(ch, {
        ch,
        context: `${i > 8 ? "…" : ""}${before}${ch}${after}${i + 5 < chars.length ? "…" : ""}`,
        afterKatakana: i > 0 && /[ァ-ヺー]/.test(chars[i - 1]),
      });
    });
    return Array.from(found.values());
  }

  // ===== 商品説明などのHTMLの検査 =====
  // する蔵への登録はできても、あとでモール（楽天・Yahoo!）へ反映するときに、HTMLの不備（閉じ忘れ等）や
  // その欄で使えないタグが原因でエラーになることがある（ページ作成担当者からのフィードバックより）。
  // 登録の前に、次を調べてイエローで知らせる。
  //  ・閉じタグの書き忘れ（<center>を閉じていない等）、開始タグのない閉じタグ、入れ子の順序違い
  //  ・タグの「>」・属性の引用符・コメントの閉じ忘れ
  //  ・その欄で使えないタグ（する蔵の画面の「？」に出ている「使用可能HTML」の一覧と照らす）
  //  ・楽天のスマホ用商品説明文で使えないstyle属性（実際に楽天の登録でエラーになったことがある）
  const HTML_CHECK_SEVERITY_KEY = "HTMLの検査";
  const HTML_HINT_MARKER = "【使用可能HTML】";
  // 項目名（論理キー）と、メッセージに出す名前。style属性が使えない欄はforbidStyleを付ける。
  const HTML_CHECK_TARGETS = [
    { key: "楽天PC用キャッチコピー", label: "楽天のPC用キャッチコピー" },
    { key: "楽天PC用商品説明文", label: "楽天のPC用商品説明文" },
    { key: "楽天PC用販売説明文", label: "楽天のPC用販売説明文" },
    { key: "楽天モバイル用商品説明文", label: "楽天のモバイル用商品説明文" },
    { key: "楽天スマホ用商品説明文", label: "楽天のスマホ用商品説明文", forbidStyle: true },
    { key: "ヤフーキャッチコピー", label: "Yahoo!のキャッチコピー" },
    { key: "ヤフー商品説明", label: "Yahoo!の商品説明" },
    { key: "ヤフー商品情報", label: "Yahoo!の商品情報" },
    { key: "Yahooひと言コメント", label: "Yahoo!のひと言コメント" },
    { key: "Yahooフリースペース1", label: "Yahoo!のフリースペース1" },
    { key: "Yahooフリースペース2", label: "Yahoo!のフリースペース2" },
    { key: "Yahooフリースペース3", label: "Yahoo!のフリースペース3" },
    { key: "Yahooスマートフォン用フリースペース", label: "Yahoo!のスマートフォン用フリースペース" },
  ];
  // 閉じタグが要らない要素（<br>等）
  const HTML_VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
  // 終了タグを省略してもHTMLの仕様上は正しい要素（次の同じ種類の開始タグや、外側の終了タグで自然に閉じる）。
  // 閉じ忘れとしては指摘しない（<center>や<font>のように省略できない要素だけを指摘する）。
  const HTML_OPTIONAL_END_TAGS = new Set(["p", "li", "dt", "dd", "tr", "td", "th", "thead", "tbody", "tfoot", "colgroup", "option", "optgroup"]);
  // 「この開始タグが来たら、いま開いている○○は自然に閉じる」という関係（省略できる終了タグの扱い）
  const HTML_IMPLICIT_CLOSE = {
    p: ["p"],
    li: ["li"],
    dt: ["dt", "dd"],
    dd: ["dt", "dd"],
    td: ["td", "th"],
    th: ["td", "th"],
    tr: ["td", "th", "tr"],
    thead: ["td", "th", "tr", "thead", "tbody", "tfoot"],
    tbody: ["td", "th", "tr", "thead", "tbody", "tfoot"],
    tfoot: ["td", "th", "tr", "thead", "tbody", "tfoot"],
    option: ["option"],
  };

  // その欄の「使用可能HTML」の説明文（例:「【使用可能HTML】a、img、table、…、hrのみ」「…不可」）から、
  // 使えるタグ名の集合を返す。「不可」なら空の集合、読み取れなければnull（その欄は使えないタグの確認をしない）。
  function parseAllowedHtmlHint(hint) {
    const text = String(hint || "");
    const at = text.indexOf(HTML_HINT_MARKER);
    if (at === -1) return null;
    const rest = text.slice(at + HTML_HINT_MARKER.length).trim();
    if (/^不可/.test(rest)) return new Set();
    const tags = rest
      .replace(/のみ\s*$/, "")
      .split(/[、,，\s　]+/)
      .map((t) => t.trim().toLowerCase())
      .filter((t) => /^[a-z][a-z0-9]*$/.test(t));
    return tags.length ? new Set(tags) : null;
  }

  // HTMLの文字列からタグを順に取り出す（ブラウザと同じように、属性の値の中の「>」は区切りとみなさない）。
  // 戻り値: { tokens: [{ type: "open"|"close", name, attrs: [属性名], selfClosing, start, end }], problems: [{ kind, tag? }] }
  // （start/endは、タグ全体「<span style="…">」の文字列上の位置。メッセージに該当箇所を出すために使う）
  // 「<5mm」のように「<」の後ろが英字でないものはタグとみなさない。
  function scanHtmlTags(text) {
    const tokens = [];
    const problems = [];
    const len = text.length;
    let i = 0;
    while (i < len) {
      const lt = text.indexOf("<", i);
      if (lt === -1) break;
      if (text.startsWith("<!--", lt)) {
        const end = text.indexOf("-->", lt + 4);
        if (end === -1) {
          problems.push({ kind: "unterminated-comment" });
          break;
        }
        i = end + 3;
        continue;
      }
      const m = /^<(\/?)([A-Za-z][A-Za-z0-9]*)/.exec(text.slice(lt, lt + 64));
      if (!m) {
        i = lt + 1;
        continue;
      }
      const name = m[2].toLowerCase();
      const attrs = [];
      let selfClosing = false;
      let ended = false;
      let j = lt + m[0].length;
      while (j < len) {
        const ch = text[j];
        if (ch === ">") {
          ended = true;
          j++;
          break;
        }
        if (/\s/.test(ch)) {
          j++;
          continue;
        }
        if (ch === "/") {
          if (text[j + 1] === ">") selfClosing = true;
          j++;
          continue;
        }
        let k = j + 1;
        while (k < len && !/[\s=>/]/.test(text[k])) k++;
        attrs.push(text.slice(j, k).toLowerCase());
        j = k;
        while (j < len && /\s/.test(text[j])) j++;
        if (text[j] === "=") {
          j++;
          while (j < len && /\s/.test(text[j])) j++;
          const quote = text[j];
          if (quote === '"' || quote === "'") {
            const close = text.indexOf(quote, j + 1);
            if (close === -1) {
              j = len;
              break;
            }
            j = close + 1;
          } else {
            while (j < len && !/[\s>]/.test(text[j])) j++;
          }
        }
      }
      if (!ended) {
        problems.push({ kind: "unterminated-tag", tag: name });
        break;
      }
      tokens.push({ type: m[1] === "/" ? "close" : "open", name, attrs, selfClosing, start: lt, end: j });
      i = j;
    }
    return { tokens, problems };
  }

  // HTMLの構造を調べる。戻り値:
  //   issues: [{ kind: "unclosed"|"stray-close"|"misnested"|"unterminated-tag"|"unterminated-comment", tag?, other? }]
  //   openTags: Map(タグ名 → 開始タグの数)、styleTags: Map(タグ名 → style属性を持つ数)
  //   openSamples: Map(タグ名 → 該当箇所の表示用の文字列（ソースの書き方のまま。最初の数件だけ）)
  function analyzeHtml(html) {
    const source = String(html || "");
    const { tokens, problems } = scanHtmlTags(source);
    const issues = problems.slice();
    const openTags = new Map();
    const styleTags = new Map();
    const openSamples = new Map();
    const stack = [];
    // 外側の終了タグに先に閉じられてしまった要素（入れ子の順序違いか、閉じ忘れかを後で見分けるために覚えておく）
    const skipped = [];
    const popWhile = (names) => {
      while (stack.length && names.includes(stack[stack.length - 1])) stack.pop();
    };
    for (const tk of tokens) {
      if (tk.type === "open") {
        openTags.set(tk.name, (openTags.get(tk.name) || 0) + 1);
        if (tk.attrs.includes("style")) styleTags.set(tk.name, (styleTags.get(tk.name) || 0) + 1);
        const samples = openSamples.get(tk.name) || [];
        if (samples.length < HTML_SAMPLE_LIMIT) {
          samples.push(htmlSampleText(source, tk));
          openSamples.set(tk.name, samples);
        }
        if (HTML_VOID_TAGS.has(tk.name) || tk.selfClosing) continue;
        if (HTML_IMPLICIT_CLOSE[tk.name]) popWhile(HTML_IMPLICIT_CLOSE[tk.name]);
        stack.push(tk.name);
        continue;
      }
      const at = stack.lastIndexOf(tk.name);
      if (at === -1) {
        const sk = skipped.map((s) => s.name).lastIndexOf(tk.name);
        if (sk !== -1) {
          const [s] = skipped.splice(sk, 1);
          issues.push({ kind: "misnested", tag: tk.name, other: s.closedBy });
        } else {
          issues.push({ kind: "stray-close", tag: tk.name });
        }
        continue;
      }
      for (let k = stack.length - 1; k > at; k--) {
        if (!HTML_OPTIONAL_END_TAGS.has(stack[k])) skipped.push({ name: stack[k], closedBy: tk.name });
      }
      stack.length = at;
    }
    stack.forEach((name) => {
      if (!HTML_OPTIONAL_END_TAGS.has(name)) issues.push({ kind: "unclosed", tag: name });
    });
    skipped.forEach((s) => issues.push({ kind: "unclosed", tag: s.name }));
    return { issues, openTags, styleTags, openSamples };
  }

  // 「使えないタグ」の該当箇所を、ブラウザの検索（Ctrl+F）で見つけられるように、ソースに書かれているままの文字で示す。
  // タグが長いときは先頭の数十文字までを「…」つきで、短いときはタグのあとに続く文字（同じタグを見分ける手がかり）も付ける。
  const HTML_SAMPLE_LIMIT = 4; // 覚えておく該当箇所の数（表示は3件まで。残りは個数だけ）
  const HTML_SAMPLE_TAG_CHARS = 30;
  const HTML_SAMPLE_AFTER_CHARS = 12;
  function htmlSampleText(source, tk) {
    const raw = source.slice(tk.start, tk.end);
    if (raw.length > HTML_SAMPLE_TAG_CHARS) return raw.slice(0, HTML_SAMPLE_TAG_CHARS) + "…";
    const following = /^[^<\r\n]*/.exec(source.slice(tk.end, tk.end + 80))[0].replace(/\s+$/, "");
    if (!following.trim()) return raw;
    return raw + (following.length > HTML_SAMPLE_AFTER_CHARS ? following.slice(0, HTML_SAMPLE_AFTER_CHARS) + "…" : following);
  }

  // 使えないタグの文。該当箇所（ソースの書き方のまま）を添える。属性つきのタグ（<span style="…">）は
  // 「<span>」で検索しても見つからないため、「<span」で検索するよう案内する。
  function describeDisallowedTag(tag, count, samples) {
    const head = `「<${tag}>」はこの欄では使えないタグです`;
    if (!samples.length) return head + (count > 1 ? `（${count}か所）` : "");
    const listed = samples.slice(0, 3);
    const rest = count - listed.length;
    const where = `該当箇所：${listed.map((s) => `「${s}」`).join("／")}${rest > 0 ? `ほか${rest}か所` : ""}`;
    const searchHint = samples.some((s) => !s.startsWith(`<${tag}>`)) ? `。「<${tag}」で検索すると探せます` : "";
    return `${head}（${count > 1 ? `${count}か所。` : ""}${where}${searchHint}）`;
  }

  // 検査の結果を、表示用の短い文の一覧にする（同じ内容は個数にまとめる）。
  // allowed: その欄で使えるタグの集合（不明ならnull）、forbidStyle: style属性が使えない欄か
  function describeHtmlProblems(analysis, allowed, forbidStyle) {
    const grouped = new Map();
    const add = (key, make) => {
      const found = grouped.get(key);
      if (found) found.count++;
      else grouped.set(key, { count: 1, make });
    };
    analysis.issues.forEach((it) => {
      const key = `${it.kind}:${it.tag || ""}:${it.other || ""}`;
      if (it.kind === "unclosed") {
        add(key, (n) => (n === 1 ? `「<${it.tag}>」が閉じられていません（「</${it.tag}>」がありません）` : `「<${it.tag}>」が閉じられていません（「</${it.tag}>」が${n}個足りません）`));
      } else if (it.kind === "stray-close") {
        add(key, (n) => `「</${it.tag}>」に対応する開始タグ「<${it.tag}>」がありません${n > 1 ? `（${n}か所）` : ""}`);
      } else if (it.kind === "misnested") {
        add(key, () => `「<${it.other}>」と「<${it.tag}>」の入れ子の順序が正しくありません（「</${it.tag}>」を「</${it.other}>」より先に書いてください）`);
      } else if (it.kind === "unterminated-tag") {
        add(key, () => `「<${it.tag}」の最後の「>」がありません（タグ、または属性の「"」が閉じられていません）`);
      } else if (it.kind === "unterminated-comment") {
        add(key, () => "コメントの開始「<!--」が「-->」で閉じられていません");
      }
    });
    if (allowed) {
      analysis.openTags.forEach((count, tag) => {
        if (!allowed.has(tag)) {
          const samples = (analysis.openSamples && analysis.openSamples.get(tag)) || [];
          grouped.set(`disallowed:${tag}`, { count, make: (n) => describeDisallowedTag(tag, n, samples) });
        }
      });
    }
    if (forbidStyle && analysis.styleTags.size) {
      const names = Array.from(analysis.styleTags.keys()).map((t) => `<${t}>`).join("・");
      grouped.set("style", { count: 1, make: () => `「style」属性はこの欄では使えません（${names}に付いています）` });
    }
    return Array.from(grouped.values()).map((g) => g.make(g.count));
  }

  // domValues[key]のHTMLを検査して、問題があれば欄ごとにイエローで知らせる。
  // domValues.__htmlHints[key]は、する蔵の画面でその欄の「？」に出ている説明文（content.jsが集めたもの）。
  function checkHtmlProblems(domValues, addFinding) {
    const MAX_LISTED = 5;
    const hints = (domValues && domValues.__htmlHints) || {};
    HTML_CHECK_TARGETS.forEach((target) => {
      const html = domValues[target.key];
      if (!html || !String(html).trim()) return;
      const problems = describeHtmlProblems(analyzeHtml(html), parseAllowedHtmlHint(hints[target.key]), !!target.forbidStyle);
      if (!problems.length) return;
      const listed = problems.slice(0, MAX_LISTED).join("／");
      const more = problems.length > MAX_LISTED ? `／ほか${problems.length - MAX_LISTED}件` : "";
      addFinding(
        `html_check_${target.key}`,
        `${target.label}のHTMLに問題があります：${listed}${more}。モールへの反映でエラーになることがあるため、HTMLを修正してください`,
        "yellow",
        { targetKey: target.key },
        HTML_CHECK_SEVERITY_KEY
      );
    });
  }

  // ===== 商品名の「色・左右・前後」の食い違い =====
  // 同じ商品のモール別の商品名（楽天・Yahoo!）や基本情報の商品名では、色（ブルー等）・左右（右・左）・
  // 前後（フロント・リア）は同じ値でなければならない。1d.（楽天とYahoo!の商品名の差異チェック）は、
  // 文字数の都合で検索ワード欄や説明文へ移した語を許容するため、説明文に「レッド」「ブルー」が並んでいると、
  // 「ブルーの商品なのに楽天の商品名がレッドのまま」でも見逃してしまう（ページ作成担当者からの
  // フィードバックより）。そのため、互いに相手に無い値を持っている場合（楽天がレッド・Yahoo!がブルー等）は、
  // 説明文を見ずに食い違いとして指摘する。片方がもう片方の一部だけの場合（楽天が「ブラック/ブルー」・
  // Yahoo!が「ブラック」等）は、文字数の都合の省略の可能性があるため対象外にする。
  const NAME_ATTRIBUTE_SEVERITY_KEY = "商品名の色・左右・前後の不一致";
  const NAME_ATTRIBUTE_GROUPS = [
    { key: "color", label: "色" },
    { key: "side", label: "左右" },
    { key: "position", label: "前後（フロント／リア）" },
  ];
  // 色の語は、カタカナの連なりの全体が色の名前のときだけ色とみなす（「ベースグレード」の「グレー」、
  // 「ブルートゥース」の「ブルー」、「ワインディング」の「ワイン」を色と間違えないため）
  const COLOR_BASE_WORDS = new Set([
    "ブラック", "ホワイト", "レッド", "ブルー", "グリーン", "イエロー", "オレンジ", "ピンク", "パープル",
    "ブラウン", "グレー", "シルバー", "ゴールド", "ベージュ", "ネイビー", "カーキ", "ガンメタ", "ブロンズ",
    "アイボリー", "バイオレット", "ターコイズ", "マゼンタ", "ワインレッド", "クリア", "スモーク",
  ]);
  const COLOR_SYNONYMS = { グレイ: "グレー", ガンメタル: "ガンメタ", ガンメタリック: "ガンメタ" };
  const COLOR_MODIFIERS = [
    "ライト", "ダーク", "スカイ", "ネイビー", "メタリック", "ピュア", "マット", "ディープ", "パステル",
    "ロイヤル", "チタン", "パール", "ブライト", "アッシュ", "オリーブ", "ミント", "ローズ",
  ];
  const ENGLISH_COLORS = {
    black: "ブラック", white: "ホワイト", red: "レッド", blue: "ブルー", green: "グリーン", yellow: "イエロー",
    orange: "オレンジ", pink: "ピンク", purple: "パープル", brown: "ブラウン", gray: "グレー", grey: "グレー",
    silver: "シルバー", gold: "ゴールド", beige: "ベージュ", navy: "ネイビー", khaki: "カーキ",
  };
  const KANJI_COLORS = {
    黒: "ブラック", 白: "ホワイト", 赤: "レッド", 青: "ブルー", 緑: "グリーン", 黄: "イエロー",
    紫: "パープル", 茶: "ブラウン", 銀: "シルバー", 金: "ゴールド", 灰: "グレー",
  };
  // 「リアル」「リアクション」等の別の語を前後の「リア」と間違えないための除外
  const POSITION_RE = /フロント|(?<![ァ-ヶ])(?:リア|リヤ)(?!ル|リ|クション|クター|クト|ライズ)/g;
  const SIDE_RE = /右|左|(?<![A-Za-z0-9])(?:RH|LH)(?![A-Za-z0-9])/gi;

  // カタカナの連なり1つが色の名前なら、その色（「ライトブルー」等の修飾付きも含む）を返す。違えばnull
  function colorTokenOfKatakanaRun(run) {
    let rest = run;
    let prefix = "";
    for (let i = 0; i < 3; i++) {
      const base = COLOR_SYNONYMS[rest] || rest;
      if (COLOR_BASE_WORDS.has(base)) return prefix + base;
      const modifier = COLOR_MODIFIERS.find((m) => rest.startsWith(m) && rest.length > m.length);
      if (!modifier) return null;
      prefix += modifier;
      rest = rest.slice(modifier.length);
    }
    return null;
  }

  // 商品名から色・左右・前後の値を取り出す。戻り値: { color, side, position }（それぞれ 正規化した値→元の表記 のMap）。
  // 表記ゆれ（ブラック/Black/黒、グレー/グレイ、フロント、リア/リヤ、右/RH）は同じ値にそろえる。
  function extractNameAttributes(text) {
    const normalized = normalizeText(stripHtmlTags(text));
    const attrs = { color: new Map(), side: new Map(), position: new Map() };
    const put = (group, value, raw) => {
      if (!attrs[group].has(value)) attrs[group].set(value, raw);
    };
    (normalized.match(/[ァ-ヶー]+/g) || []).forEach((run) => {
      const color = colorTokenOfKatakanaRun(run);
      if (color) put("color", color, run);
    });
    for (const m of normalized.matchAll(/(?<![A-Za-z])[A-Za-z]+(?![A-Za-z])/g)) {
      const color = ENGLISH_COLORS[m[0].toLowerCase()];
      if (color) put("color", color, m[0]);
    }
    // 漢字1文字の色は、前後が漢字・かなでない場合だけ（「黄ばみ」「金具」等を除くため）
    for (const m of normalized.matchAll(/(?<![一-龥ぁ-んァ-ヶー])[黒白赤青緑黄紫茶銀金灰](?![一-龥ぁ-んァ-ヶー])/g)) {
      put("color", KANJI_COLORS[m[0]], m[0]);
    }
    for (const m of normalized.matchAll(SIDE_RE)) {
      const raw = m[0];
      put("side", raw === "右" || raw.toUpperCase() === "RH" ? "右" : "左", raw);
    }
    for (const m of normalized.matchAll(POSITION_RE)) {
      put("position", m[0] === "フロント" ? "フロント" : "リア", m[0]);
    }
    return attrs;
  }

  // 2つの値の集まりが「互いに相手に無い値を持っている」（食い違っている）なら、それぞれにしかない値を返す
  function attributeConflict(a, b) {
    const onlyA = Array.from(a.keys()).filter((v) => !b.has(v));
    const onlyB = Array.from(b.keys()).filter((v) => !a.has(v));
    return onlyA.length && onlyB.length ? { onlyA, onlyB } : null;
  }

  // 楽天・Yahoo!の商品名と基本情報の商品名の、色・左右・前後の食い違いをイエロー等で指摘する。
  // 戻り値: 1d.で同じ語を二重に指摘しないための、指摘済みの値 { rakuten: Map(項目→Set), yahoo: Map(項目→Set) }
  function checkNameAttributeConflicts(domValues, severityMap, addFinding) {
    const reported = { rakuten: new Map(), yahoo: new Map() };
    if (severityMap && severityMap[NAME_ATTRIBUTE_SEVERITY_KEY] === "none") return reported;
    const attrsOf = (key) => (stripHtmlTags(domValues[key] || "") ? extractNameAttributes(domValues[key]) : null);
    const rakuten = attrsOf("楽天商品名");
    const yahoo = attrsOf("Yahoo商品名");
    const base = attrsOf("商品名");
    const quote = (values) => `「${values.join("、")}」`;

    NAME_ATTRIBUTE_GROUPS.forEach(({ key, label }) => {
      const r = rakuten && rakuten[key];
      const y = yahoo && yahoo[key];
      const b = base ? base[key] : new Map();

      // 楽天とYahoo!の商品名同士が食い違っている場合。どちらが違うか分かるよう、基本情報の商品名の値も添える
      const mallConflict = r && y ? attributeConflict(r, y) : null;
      if (mallConflict) {
        const rakutenOffBase = b.size ? attributeConflict(r, b) : null;
        const yahooOffBase = b.size ? attributeConflict(y, b) : null;
        addFinding(
          `name_attribute_conflict_${key}`,
          `楽天の商品名とYahoo!の商品名で、${label}が食い違っています（楽天:${quote(mallConflict.onlyA)}／Yahoo!:${quote(mallConflict.onlyB)}${b.size ? `／基本情報の商品名:${quote(Array.from(b.keys()))}` : ""}）。コピー元のまま更新し忘れていないか確認してください`,
          "yellow",
          { targetKey: yahooOffBase && !rakutenOffBase ? "Yahoo商品名" : "楽天商品名" },
          NAME_ATTRIBUTE_SEVERITY_KEY
        );
        reported.rakuten.set(key, new Set(mallConflict.onlyA));
        reported.yahoo.set(key, new Set(mallConflict.onlyB));
        return;
      }

      // 楽天とYahoo!は同じだが、基本情報の商品名と食い違っている場合（両方ともコピー元のまま等）
      if (!b.size) return;
      const off = [
        { label: "楽天", key: "楽天商品名", conflict: r ? attributeConflict(r, b) : null },
        { label: "Yahoo!", key: "Yahoo商品名", conflict: y ? attributeConflict(y, b) : null },
      ].filter((m) => m.conflict);
      if (!off.length) return;
      const sameValues = off.length === 2 && off[0].conflict.onlyA.join() === off[1].conflict.onlyA.join();
      (sameValues ? [{ label: "楽天・Yahoo!", key: "楽天商品名", conflict: off[0].conflict }] : off).forEach((m) => {
        addFinding(
          `name_attribute_conflict_${key}_${m.key}`,
          `${m.label}の商品名の${label}は${quote(m.conflict.onlyA)}ですが、基本情報の商品名は${quote(m.conflict.onlyB)}です。コピー元のまま更新し忘れていないか確認してください`,
          "yellow",
          { targetKey: m.key },
          NAME_ATTRIBUTE_SEVERITY_KEY
        );
      });
    });
    return reported;
  }

  // 1d.の「〜にしかない語」から、すでに色・左右・前後の食い違いとして指摘した語を除く
  function withoutReportedAttributeWords(phrases, reportedMap) {
    if (!reportedMap.size) return phrases;
    return phrases
      .map((phrase) =>
        phrase
          .split(/[\s　]+/)
          .filter((word) => {
            const attrs = extractNameAttributes(word);
            return !NAME_ATTRIBUTE_GROUPS.some(
              ({ key }) => reportedMap.has(key) && Array.from(attrs[key].keys()).some((v) => reportedMap.get(key).has(v))
            );
          })
          .join(" ")
      )
      .filter(Boolean);
  }

  // 商品タイプの表記（の直前の語）が、サイトカテゴリのいずれかの階層と関係しているか
  // （「シートレール BTタイプ」と「…≫シートレール≫フルバケットシート用≫BGタイプ」等）
  function isTypeRelatedToCategory(entry, otherSegments) {
    return entry.words.some(
      (w) => w.length >= 2 && otherSegments.some((s) => s.length >= 2 && (s.includes(w) || w.includes(s)))
    );
  }

  // 全角英数記号→半角変換。管理表の値が全角英字（「１５０ｍｍ」等）で入力されていても、
  // 半角表記の商品名等と正しく一致判定できるようにするため、数字だけでなくU+FF01～U+FF5E
  // （全角英字・記号）全体を対象にする（全角スペースU+3000はこの範囲に含まれず対象外だが、
  // 語の区切り判定では半角/全角スペースどちらも扱っているため問題ない）。
  function toHalfWidth(str) {
    return String(str).replace(/[！-～]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
  }

  // 半角カタカナ→全角カタカナ変換。管理表の値が半角カタカナ（「NURMAN Gﾛｺﾞ ｶｰﾎﾞﾝ」等、
  // コピー&ペースト元の都合等で混入することがある）で入力されていても、全角表記の商品名と
  // 正しく一致判定できるようにする。濁点・半濁点（ﾞ/ﾟ）は単独の半角文字として続くため、
  // 直前の仮名と組み合わせて濁音・半濁音の全角文字（例:"ｺ"+"ﾞ"→"ゴ"）に変換する。
  const HW_KATAKANA_BASE = {
    "｡": "。", "｢": "「", "｣": "」", "､": "、", "･": "・",
    "ｦ": "ヲ", "ｧ": "ァ", "ｨ": "ィ", "ｩ": "ゥ", "ｪ": "ェ", "ｫ": "ォ",
    "ｬ": "ャ", "ｭ": "ュ", "ｮ": "ョ", "ｯ": "ッ", "ｰ": "ー",
    "ｱ": "ア", "ｲ": "イ", "ｳ": "ウ", "ｴ": "エ", "ｵ": "オ",
    "ｶ": "カ", "ｷ": "キ", "ｸ": "ク", "ｹ": "ケ", "ｺ": "コ",
    "ｻ": "サ", "ｼ": "シ", "ｽ": "ス", "ｾ": "セ", "ｿ": "ソ",
    "ﾀ": "タ", "ﾁ": "チ", "ﾂ": "ツ", "ﾃ": "テ", "ﾄ": "ト",
    "ﾅ": "ナ", "ﾆ": "ニ", "ﾇ": "ヌ", "ﾈ": "ネ", "ﾉ": "ノ",
    "ﾊ": "ハ", "ﾋ": "ヒ", "ﾌ": "フ", "ﾍ": "ヘ", "ﾎ": "ホ",
    "ﾏ": "マ", "ﾐ": "ミ", "ﾑ": "ム", "ﾒ": "メ", "ﾓ": "モ",
    "ﾔ": "ヤ", "ﾕ": "ユ", "ﾖ": "ヨ",
    "ﾗ": "ラ", "ﾘ": "リ", "ﾙ": "ル", "ﾚ": "レ", "ﾛ": "ロ",
    "ﾜ": "ワ", "ﾝ": "ン",
  };
  const HW_VOICED_MAP = {
    ウ: "ヴ",
    カ: "ガ", キ: "ギ", ク: "グ", ケ: "ゲ", コ: "ゴ",
    サ: "ザ", シ: "ジ", ス: "ズ", セ: "ゼ", ソ: "ゾ",
    タ: "ダ", チ: "ヂ", ツ: "ヅ", テ: "デ", ト: "ド",
    ハ: "バ", ヒ: "ビ", フ: "ブ", ヘ: "ベ", ホ: "ボ",
  };
  const HW_SEMIVOICED_MAP = { ハ: "パ", ヒ: "ピ", フ: "プ", ヘ: "ペ", ホ: "ポ" };

  function halfWidthKatakanaToFullWidth(str) {
    const s = String(str);
    let out = "";
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      const base = HW_KATAKANA_BASE[ch];
      if (base) {
        const next = s[i + 1];
        if (next === "ﾞ" && HW_VOICED_MAP[base]) {
          out += HW_VOICED_MAP[base];
          i++;
        } else if (next === "ﾟ" && HW_SEMIVOICED_MAP[base]) {
          out += HW_SEMIVOICED_MAP[base];
          i++;
        } else {
          out += base;
        }
      } else if (ch === "ﾞ") {
        out += "゛";
      } else if (ch === "ﾟ") {
        out += "゜";
      } else {
        out += ch;
      }
    }
    return out;
  }

  // ローマ数字（環境依存文字。Ⅰ〜Ⅻ・ⅰ〜ⅻ等）→半角英字の組み合わせ（I〜XII等）に変換。
  // する蔵側は環境依存文字が登録できないため、管理表の「STRADIAⅢ」等は「STRADIAIII」のように
  // 手打ちで置き換えて運用されている。見た目は同じ車種名でも文字コードが異なり一致しないため。
  const ROMAN_NUMERAL_MAP = {
    "Ⅰ": "I", "Ⅱ": "II", "Ⅲ": "III", "Ⅳ": "IV", "Ⅴ": "V", "Ⅵ": "VI",
    "Ⅶ": "VII", "Ⅷ": "VIII", "Ⅸ": "IX", "Ⅹ": "X", "Ⅺ": "XI", "Ⅻ": "XII",
    "Ⅼ": "L", "Ⅽ": "C", "Ⅾ": "D", "Ⅿ": "M",
    "ⅰ": "I", "ⅱ": "II", "ⅲ": "III", "ⅳ": "IV", "ⅴ": "V", "ⅵ": "VI",
    "ⅶ": "VII", "ⅷ": "VIII", "ⅸ": "IX", "ⅹ": "X", "ⅺ": "XI", "ⅻ": "XII",
    "ⅼ": "L", "ⅽ": "C", "ⅾ": "D", "ⅿ": "M",
  };
  function normalizeRomanNumerals(str) {
    return String(str).replace(/[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩⅪⅫⅬⅭⅮⅯⅰⅱⅲⅳⅴⅵⅶⅷⅸⅹⅺⅻⅼⅽⅾⅿ]/g, (ch) => ROMAN_NUMERAL_MAP[ch] || ch);
  }

  // 価格・品番などの正規化比較用: 全角数字→半角、カンマ・空白除去、大文字小文字統一
  function normalizeForCompare(value) {
    if (value === null || value === undefined) return "";
    let s = String(value);
    s = toHalfWidth(s);
    s = halfWidthKatakanaToFullWidth(s);
    s = normalizeRomanNumerals(s);
    s = s.replace(/[，,]/g, "");
    s = s.replace(/\s+/g, "");
    s = s.trim().toLowerCase();
    return s;
  }

  // 説明文などの自由テキスト走査用: 改行・全角スペースは残しつつ軽く正規化
  function normalizeText(value) {
    if (value === null || value === undefined) return "";
    return normalizeRomanNumerals(halfWidthKatakanaToFullWidth(toHalfWidth(String(value))));
  }

  function valuesEqual(a, b) {
    const na = normalizeForCompare(a);
    const nb = normalizeForCompare(b);
    if (na === "" && nb === "") return true;
    // 管理表の金額は税抜×1.1等の計算式で端数（例: 898×1.1=987.8）が生じることがあるが、
    // 円は整数でしか入力されないため、両方とも数値として読める場合は四捨五入して比較する
    // （ページ作成担当者からのフィードバックより：管理表の表示上の数字に合っていればよい）
    const numA = Number(na);
    const numB = Number(nb);
    if (na !== "" && nb !== "" && Number.isFinite(numA) && Number.isFinite(numB)) {
      return Math.round(numA) === Math.round(numB);
    }
    return na === nb;
  }

  // 金額をメッセージ・コピーボタンに表示する際、管理表の端数付きの生値（例: 987.8）ではなく
  // 表示上の整数（例: 988）を見せる／コピーさせるための整形
  function formatAmountForDisplay(value) {
    const normalized = normalizeForCompare(value);
    const num = Number(normalized);
    if (normalized !== "" && Number.isFinite(num)) return String(Math.round(num));
    return value;
  }

  // productSheetConfigs: [{ sheetName, columnMap: { logicalKey: headerName } }]
  // managementWorkbook.sheets: { [sheetName]: { headers: [...], rows: [ {header: value, ...} ] } }
  function findManagementRow(companyCode, managementWorkbook, productSheetConfigs) {
    if (!managementWorkbook || !productSheetConfigs) return null;
    const target = normalizeForCompare(companyCode);
    if (!target) return null;

    for (const cfg of productSheetConfigs) {
      const sheet = managementWorkbook.sheets[cfg.sheetName];
      const codeHeader = cfg.columnMap && cfg.columnMap["自社品番"];
      if (!sheet || !codeHeader) continue;

      for (const row of sheet.rows) {
        if (normalizeForCompare(row[codeHeader]) === target) {
          return { sheetName: cfg.sheetName, columnMap: cfg.columnMap, row };
        }
      }
    }
    return null;
  }

  // 管理表の他の行（managementMatchの行以外）のSKUが、skuValueと同じものを探し、その自社品番を返す（無ければnull）。
  // セット商品のSKU・正規JANは、他の商品と重ならなければ何でもよい、という確認に使う。
  // 「なし」「janなし」のようにSKUが無いことを書いた値が、たくさんの行で重なっていても、重なりとは見なさないよう、
  // 数字を含み4文字以上の値だけを対象にする。管理表の行（managementMatch）が分からないときは、自分の行を
  // 除けないので確認しない。
  function findOtherProductBySku(skuValue, managementMatch, managementWorkbook, productSheetConfigs) {
    if (!managementMatch || !managementWorkbook || !productSheetConfigs) return null;
    const target = normalizeForCompare(skuValue);
    if (target.length < 4 || !/\d/.test(target)) return null;
    for (const cfg of productSheetConfigs) {
      const sheet = managementWorkbook.sheets && managementWorkbook.sheets[cfg.sheetName];
      const skuHeader = cfg.columnMap && cfg.columnMap["SKU"];
      const codeHeader = cfg.columnMap && cfg.columnMap["自社品番"];
      if (!sheet || !skuHeader || !codeHeader) continue;
      for (const row of sheet.rows) {
        if (row === managementMatch.row) continue;
        if (normalizeForCompare(row[skuHeader]) === target) return String(row[codeHeader] || "");
      }
    }
    return null;
  }

  // 自社品番に、セットを表す区切り（ハイフンで区切った「set」「2set」「set1」。例: speasy-bac-ke18r-set）があるか
  function hasSetSegment(code) {
    return String(code || "").toLowerCase().split("-").some((seg) => /^\d*set\d*$/.test(seg));
  }

  // セット商品の管理表の行から、構成品（単品）の行を探す。楽天のカタログIDに入れる、代表となる単品のJANコードを特定するため。
  // 見つけ方は2つ。
  //  ・管理表のSKU欄が単品の品番になっている（スピージー）→ findRepresentativeProductRow
  //  ・管理表の品番が「ER266BS3 2set」（同じ単品を数量ぶん）や「A+B」（複数の構成品）の書き方のとき、同じメーカー
  //    （自社品番の接頭辞が同じ）の単品の行から、品番が同じものを探す。構成品がすべて見つかったときだけ使う
  //    （一部しか見つからないと、代表がどれか分からないため）。
  // 自社品番に「-set」「-2set」等が付いていない商品は、この2つ目の見つけ方の対象にしない（品番の末尾に「+」が付いた
  // だけの単品などを、取り違えないため）。
  // 戻り値: [{ sheetName, columnMap, row }, ...]（見つからなければ空配列）
  function findSetComponentRows(managementMatch, managementWorkbook, productSheetConfigs) {
    const results = [];
    if (!managementMatch || !managementWorkbook || !productSheetConfigs) return results;
    const rep = findRepresentativeProductRow(managementMatch, managementWorkbook, productSheetConfigs);
    if (rep) results.push(rep);
    const columnMap = managementMatch.columnMap || {};
    const ownCode = columnMap["自社品番"] ? String(managementMatch.row[columnMap["自社品番"]] || "") : "";
    const ownPart = columnMap["品番"] ? String(managementMatch.row[columnMap["品番"]] || "") : "";
    if (!ownCode || !ownPart || !hasSetSegment(ownCode)) return results;
    const partText = ownPart.normalize("NFKC").trim();
    if (!/\+/.test(partText) && !SET_QUANTITY_SUFFIX_RE.test(partText)) return results;
    const items = parseSetComposition(ownPart);
    if (!items.length) return results;
    const prefix = ownCode.toLowerCase().split("-")[0] + "-";
    const found = [];
    for (const item of items) {
      let hit = null;
      for (const cfg of productSheetConfigs) {
        const sheet = managementWorkbook.sheets && managementWorkbook.sheets[cfg.sheetName];
        const codeHeader = cfg.columnMap && cfg.columnMap["自社品番"];
        const partHeader = cfg.columnMap && cfg.columnMap["品番"];
        if (!sheet || !codeHeader || !partHeader) continue;
        const row = sheet.rows.find(
          (r) =>
            r !== managementMatch.row &&
            String(r[codeHeader] || "").toLowerCase().startsWith(prefix) &&
            !hasSetSegment(r[codeHeader]) &&
            partNumberKey(r[partHeader]) === item.key
        );
        if (row) {
          hit = { sheetName: cfg.sheetName, columnMap: cfg.columnMap, row };
          break;
        }
      }
      if (!hit) return results;
      found.push(hit);
    }
    for (const f of found) if (!results.some((r) => r.row === f.row)) results.push(f);
    return results;
  }

  // 構成品の行（findSetComponentRowsの戻り値）から、SKU（JANコード）を取り出す。重複は除く。
  // onlyJan: true のときは、8桁・13桁の数字のSKUだけにする。戻り値: [{ code: 自社品番, sku }]
  function collectComponentSkus(matches, onlyJan) {
    const out = [];
    for (const m of matches || []) {
      const skuHeader = m.columnMap && m.columnMap["SKU"];
      const codeHeader = m.columnMap && m.columnMap["自社品番"];
      const sku = skuHeader ? m.row[skuHeader] : null;
      if (isZeroOrEmpty(sku)) continue;
      if (onlyJan && !/^\d{8}(\d{5})?$/.test(normalizeForCompare(sku))) continue;
      if (out.some((o) => valuesEqual(o.sku, sku))) continue;
      out.push({ code: codeHeader ? String(m.row[codeHeader] || "") : "", sku });
    }
    return out;
  }

  // 商品属性設定の「メーカー型番」「ブランド名」が、この商品のものになっているかの確認用。
  // 戻り値（管理表の行が分からないときはnull）:
  //  {
  //    hasPartNo: 管理表の品番があるか（無いとメーカー型番は確認しない）,
  //    ownLabel: 管理表の品番（表示用）, suggest: 入れるべき値（セットで同じ単品の数量なら単品の品番）,
  //    matchesOwn(値): 値全体が、この商品の品番（セットなら構成品の品番も）と同じか。大文字小文字・全角半角・空白・ハイフン・
  //                    英字の接頭辞（TH7105と7105）の違いは同じとみなす。品番の括弧の中に部品番号を書く形（「車種 (A+B)」）は括弧の中も
  //                    この商品の品番で、「A+B」と並べた値は順番が違ってもよい,
  //    findOther(値): 値に含まれる、管理表の他の商品の品番を { token, code } で返す（無ければnull）,
  //    brandLabel: ブランド名の確認の基準（表示用。管理表のメーカー、無ければ自社品番の頭）,
  //    matchesBrand(値): ブランド名が、管理表のメーカーか自社品番の頭（例: speasy-… の「speasy」）と合っているか。
  //                      「|」で区切った複数のブランド名は、どれか1つが合っていればよい。基準が無いときはnull
  //  }
  function normalizeBrandText(value) {
    return String(value === null || value === undefined ? "" : value)
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[^0-9a-zぁ-んァ-ヶー一-龥]/g, "");
  }

  // brandList: 決め事ファイルの「ブランド名リスト」（[{ brand, kana }]。無ければ省略）。管理表のメーカー（カナ）や自社品番の頭（英字）
  // と同じブランドの行があれば、その行の英字・カナどちらの書き方もブランド名として正しいものとみなす（「Pioneer」と「パイオニア」等）。
  function buildPartNumberContext(managementMatch, managementWorkbook, productSheetConfigs, brandList) {
    if (!managementMatch || !managementWorkbook || !productSheetConfigs) return null;
    const columnMap = managementMatch.columnMap || {};
    const ownPart = columnMap["品番"] ? String(managementMatch.row[columnMap["品番"]] || "").trim() : "";
    const ownKeys = new Set();
    let suggest = ownPart;
    if (ownPart) {
      ownKeys.add(partNumberKey(ownPart));
      const items = parseSetComposition(ownPart);
      items.forEach((item) => ownKeys.add(item.key));
      if (items.length === 1) suggest = items[0].code;
      // 品番が「ZN6 86/ZC6 BRZ (FG55W+FG50W)」のように、車種名のあとの括弧の中に部品番号（セットなら「+」区切りの構成品）を
      // 書く形のとき、メーカー型番に入れるのは括弧の中の「FG55W+FG50W」。括弧の中の全体も構成品それぞれも、この商品の品番として
      // 扱い、入れるべき値（コピーするもの）も括弧の中にする。
      const bracketed = bracketedPartNumbers(ownPart);
      bracketed.forEach((inner) => {
        ownKeys.add(partNumberKey(inner));
        parseSetComposition(inner).forEach((item) => ownKeys.add(item.key));
      });
      if (bracketed.length) suggest = bracketed[0];
    }
    const isOwn = (key) => ownKeys.has(key) || Array.from(ownKeys).some((k) => differsOnlyByAlphaPrefix(key, k));
    // 値全体が品番と同じ、または、区切って並べた品番（「A+B」「A B」）のすべてがこの商品の品番（構成品）。
    // 構成品を並べる順番が管理表と逆でもよいが、1つでも別の語（他の商品の品番・関係のない文字）が混ざれば違う。
    const isOwnValue = (value) => {
      if (isOwn(partNumberKey(value))) return true;
      const parts = String(value || "")
        .normalize("NFKC")
        .replace(/[()]/g, " ")
        .split(/[\s+,、，/・]+/)
        .map((t) => t.trim())
        .filter(Boolean);
      return parts.length > 1 && parts.every((t) => isOwn(partNumberKey(t)));
    };
    // 他の商品の品番 → その自社品番（数字を含み4文字以上のものだけ。「なし」などの代わりの値を除く）
    const others = new Map();
    if (ownPart) {
      for (const cfg of productSheetConfigs) {
        const sheet = managementWorkbook.sheets && managementWorkbook.sheets[cfg.sheetName];
        const codeHeader = cfg.columnMap && cfg.columnMap["自社品番"];
        const partHeader = cfg.columnMap && cfg.columnMap["品番"];
        if (!sheet || !codeHeader || !partHeader) continue;
        for (const row of sheet.rows) {
          if (row === managementMatch.row) continue;
          const key = partNumberKey(row[partHeader]);
          if (key.length < 4 || !/\d/.test(key) || isOwn(key) || others.has(key)) continue;
          others.set(key, String(row[codeHeader] || ""));
        }
      }
    }
    const tokensOf = (value) =>
      String(value || "")
        .normalize("NFKC")
        .split(/[\s+,、，/／・]+/)
        .map((t) => t.trim())
        .filter((t) => partNumberKey(t).length >= 4 && /\d/.test(t));

    // ブランド名の基準: 管理表のメーカー（列の対応が無くても、見出しが「メーカー」の列があれば使う）と、自社品番の頭
    // （「speasy-bac-ta02r-set」の「speasy」）。ブランド名は「ENDLESS」「エンドレス」のように英字でもカナでも書かれるため、
    // メーカー（カナ）と自社品番の頭（英字）のどちらかに合っていればよい。
    // 見出しは「メーカー\n※入力」のように、2行目以降に注記が付いていることがあるため、1行目が「メーカー」の列を探す
    const makerHeader =
      columnMap["メーカー"] ||
      (managementMatch.row ? Object.keys(managementMatch.row).find((k) => String(k).split(/\r?\n/)[0].trim() === "メーカー") : null) ||
      null;
    const makerText = makerHeader ? String(managementMatch.row[makerHeader] || "").trim() : "";
    const codeText = columnMap["自社品番"] ? String(managementMatch.row[columnMap["自社品番"]] || "").trim() : "";
    const prefixText = codeText.includes("-") ? codeText.split("-")[0] : "";
    const brandExpected = [prefixText, makerText].map(normalizeBrandText).filter((e) => e.length >= 2);
    const brandAccepted = new Set(brandExpected);
    if (brandExpected.length && Array.isArray(brandList)) {
      for (const entry of brandList) {
        const b = normalizeBrandText(entry.brand);
        const k = normalizeBrandText(entry.kana);
        if ((b && brandExpected.includes(b)) || (k && brandExpected.includes(k))) {
          if (b.length >= 2) brandAccepted.add(b);
          if (k.length >= 2) brandAccepted.add(k);
        }
      }
    }
    const brandMatches = (token) =>
      Array.from(brandAccepted).some((e) => token === e || (Math.min(token.length, e.length) >= 2 && (token.includes(e) || e.includes(token))));

    return {
      hasPartNo: ownKeys.size > 0,
      ownLabel: ownPart,
      suggest,
      matchesOwn: isOwnValue,
      findOther: (value) => {
        for (const token of tokensOf(value)) {
          const code = others.get(partNumberKey(token));
          if (code !== undefined) return { token, code };
        }
        return null;
      },
      brandLabel: makerText ? `メーカー「${makerText}」` : prefixText ? `自社品番の頭「${prefixText}」` : "",
      matchesBrand: brandExpected.length
        ? (value) =>
            String(value || "")
              .normalize("NFKC")
              .split("|")
              .map(normalizeBrandText)
              .filter(Boolean)
              .some(brandMatches)
        : null,
    };
  }

  // セット商品の管理表の「SKU」欄には、JANコードではなく、代表の単品の品番（例:「bac-hn19r」）が書かれることがある
  // （単品の行はJANコード、2個セット等の行は「単品の品番」）。その単品の行を返す（見つからなければnull）。
  // 楽天のカタログID・Yahoo!のJANコードには、セット商品でも代表の単品のSKU（JANコード）を入れる運用のため、
  // この単品の行のSKUを正しい値として使う。管理表のSKUが8桁/13桁の数字（JANコードそのもの）なら探さない。
  // 品番または自社品番がSKU欄の値と同じ行を、自分自身の行を除いて探す。「不明」のような品番らしくない値が、
  // たまたま品番が「不明」の別商品に結びつかないよう、数字を含み4文字以上の値だけを対象にする。
  function findRepresentativeProductRow(managementMatch, managementWorkbook, productSheetConfigs) {
    if (!managementMatch || !managementWorkbook || !productSheetConfigs) return null;
    const skuHeader = managementMatch.columnMap && managementMatch.columnMap["SKU"];
    const target = normalizeForCompare(skuHeader ? managementMatch.row[skuHeader] : null);
    if (!target || /^\d{8}(\d{5})?$/.test(target)) return null;
    if (target.length < 4 || !/\d/.test(target)) return null;
    for (const cfg of productSheetConfigs) {
      const sheet = managementWorkbook.sheets && managementWorkbook.sheets[cfg.sheetName];
      const codeHeader = cfg.columnMap && cfg.columnMap["自社品番"];
      const partHeader = cfg.columnMap && cfg.columnMap["品番"];
      if (!sheet || (!codeHeader && !partHeader)) continue;
      for (const row of sheet.rows) {
        if (row === managementMatch.row) continue;
        const sameCode = codeHeader && normalizeForCompare(row[codeHeader]) === target;
        const samePart = partHeader && normalizeForCompare(row[partHeader]) === target;
        if (sameCode || samePart) return { sheetName: cfg.sheetName, columnMap: cfg.columnMap, row };
      }
    }
    return null;
  }

  // 管理表の「品番」が、「他の商品の残り」を見つける目印（本文にあれば別の商品のものが残っていると疑う文字列）に
  // なるか。「FINESNOW」「適合更新マクロ」のように、数字が1つも無く、ハイフン・空白・「+」等の区切りも無い単語は、
  // シリーズ名・注記をそのまま品番欄に書いたもので、同じシリーズの商品なら画像のファイル名（finesnow-5.gif）・リンク・
  // 説明文に普通に出てくるため、目印にしない。数字を含む品番（FG55W）や、「CO-HKC-REW」のように区切りのある英字だけの
  // 品番は、品番らしいので目印にする。
  function isDistinctivePartNo(partNo) {
    const text = normalizeText(partNo).trim();
    return /\d/.test(text) || /[\s\-+/.]/.test(text);
  }

  // 管理表の「コピー元」列は、実際にする蔵でコピーした商品と食い違っていることがある
  // （似た別商品からコピーしたのに、コピー元列は更新されず古いままのケース）。
  // その場合でもコピー元品番の残存を見つけられるよう、自社品番の接頭辞（メーカー部分）が
  // 同じ「兄弟商品」を管理表から総当たりし、それらの品番一覧を返す（自分自身は除く）。
  // 戻り値: [{ code: 自社品番, partNo: 品番, model: 管理表の車種名（無ければ空文字） }, ...]
  function findSiblingPartNumbers(companyCode, managementWorkbook, productSheetConfigs) {
    const results = [];
    if (!managementWorkbook || !productSheetConfigs || !companyCode) return results;
    const raw = String(companyCode);
    const hyphenIdx = raw.indexOf("-");
    if (hyphenIdx <= 0) return results;
    const prefix = normalizeForCompare(raw.slice(0, hyphenIdx + 1));
    const selfNorm = normalizeForCompare(companyCode);
    const seen = new Set();

    for (const cfg of productSheetConfigs) {
      const sheet = managementWorkbook.sheets && managementWorkbook.sheets[cfg.sheetName];
      const codeHeader = cfg.columnMap && cfg.columnMap["自社品番"];
      const partHeader = cfg.columnMap && cfg.columnMap["品番"];
      const modelHeader = cfg.columnMap && cfg.columnMap["車種名"];
      if (!sheet || !codeHeader) continue;

      for (const row of sheet.rows) {
        const rowCode = row[codeHeader];
        const rowCodeNorm = normalizeForCompare(rowCode);
        if (!rowCodeNorm || rowCodeNorm === selfNorm || !rowCodeNorm.startsWith(prefix)) continue;
        const partNo = partHeader ? row[partHeader] : null;
        if (!partNo) continue;
        const dedupeKey = normalizeForCompare(partNo);
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        results.push({ code: rowCode, partNo, model: modelHeader ? row[modelHeader] || "" : "" });
      }
    }
    return results;
  }

  // tagSheetConfig: { sheetName, columnMap: { 自社品番, タグ, メーカー, 車種名, カテゴリ } }
  function getRequiredTags(companyCode, tagWorkbook, tagSheetConfig) {
    if (!tagWorkbook || !tagSheetConfig) return [];
    const sheet = tagWorkbook.sheets[tagSheetConfig.sheetName];
    const codeHeader = tagSheetConfig.columnMap && tagSheetConfig.columnMap["自社品番"];
    const tagHeader = tagSheetConfig.columnMap && tagSheetConfig.columnMap["タグ"];
    if (!sheet || !codeHeader || !tagHeader) return [];

    const target = normalizeForCompare(companyCode);
    const tags = [];
    for (const row of sheet.rows) {
      if (normalizeForCompare(row[codeHeader]) === target) {
        const tag = row[tagHeader];
        if (tag) tags.push(String(tag).trim());
      }
    }
    return Array.from(new Set(tags));
  }

  // 車種名（車種別タグ表の「車種正式名称」を区切った1語）を、本文から探す正規表現にする。
  //  - 英数字で始まる/終わる車種名（LS・X1・500など）は、単語の一部には一致させない。前に英数字があれば不一致。
  //    後ろは、数字を含む車種名（X1・500・GR86）なら英数字があれば不一致、英字だけの車種名（LS・LX・NX）なら
  //    英字があれば不一致（数字は続いてよい。「LX600」「NX350h」のように型式が続く書き方があるため）。
  //    （「LSD」の中の「LS」、「X1EA2」の中の「X1」、品番「GMHO-50010」の中の「500」に一致しないように）。
  //  - 日本語を含む部分の間のスペースは、有っても無くても一致にする
  //    （表は「アクティトラック」だが、商品名・説明文では「アクティ トラック」と書くことがある）。
  function vehicleNameRegExp(keyword) {
    const needle = normalizeText(keyword).toLowerCase().replace(/\s+/g, " ").trim();
    if (!needle) return null;
    const isAscii = (c) => c.charCodeAt(0) < 128;
    const escapeChar = (c) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const chars = Array.from(needle);
    let source = "";
    chars.forEach((c, i) => {
      if (c === " ") {
        source += "\\s*";
        return;
      }
      const prev = chars[i - 1];
      if (prev && prev !== " " && (!isAscii(prev) || !isAscii(c))) source += "\\s*";
      source += escapeChar(c);
    });
    const isAlnum = (c) => /[a-z0-9]/.test(c);
    const head = isAlnum(chars[0]) ? "(?<![a-z0-9])" : "";
    const tail = isAlnum(chars[chars.length - 1]) ? (/[0-9]/.test(needle) ? "(?![a-z0-9])" : "(?![a-z])") : "";
    return new RegExp(head + source + tail);
  }

  // dictConfig: { sheetName, columnMap: { 車種, 車種正式名称, カテゴリ, タグ } }
  // 商品名・説明文などの自由テキストに車種名が含まれるかをキーワード一致で調べ、
  // マッチした候補を（絞り込み・表示件数の制限をせず）すべて返す。UI表示用の上位3件への
  // 絞り込みはgetTagCandidatesが行う。ページ上の実際のタグが妥当かどうかの判定
  // （tag_unexpectedチェック）では、上位3件だけでなくこの全件と突き合わせる必要がある
  // （表示用に絞り込んだ3件だけと比べると、同じ車種名で系違いのタグ等に競り負けて
  // 本来正しいタグまで「候補にない」と誤検知してしまうため）。
  function findAllTagCandidates(text, tagWorkbook, dictConfig, excludeTags) {
    if (!tagWorkbook || !dictConfig) return [];
    const sheet = tagWorkbook.sheets[dictConfig.sheetName];
    const columnMap = dictConfig.columnMap || {};
    const tagHeader = columnMap["タグ"];
    const carHeader = columnMap["車種"];
    const carFormalHeader = columnMap["車種正式名称"];
    const categoryHeader = columnMap["カテゴリ"];
    if (!sheet || !tagHeader || (!carHeader && !carFormalHeader)) return [];

    // 説明文はHTMLのまま渡されるため、タグの中の英字（"cellspacing"の「ls」、色指定"#ff66ff"の「f66」）が
    // 車種名に一致してしまわないよう、タグを取り除いた本文だけで探す。
    const haystack = normalizeText(stripHtmlTags(text)).toLowerCase();
    if (!haystack) return [];
    const exclude = new Set((excludeTags || []).map((t) => normalizeForCompare(t)));
    const nameRegExps = new Map();
    const seenTagKeyword = new Set();
    const candidates = [];

    for (const row of sheet.rows) {
      const tag = row[tagHeader];
      if (!tag) continue;
      if (exclude.has(normalizeForCompare(tag))) continue;

      // 一致判定は「車種正式名称」（例: "ノア/ヴォクシー"）ベースで行う。
      // 「アルファード/ヴェルファイア」のような複合名は区切りごとに分けて、
      // どちらか一方の車種名だけが商品名に出てくる場合も拾えるようにする。
      // （車種正式名称の列がない表では、代わりに「車種」列で一致判定する）
      const matchSource = carFormalHeader ? row[carFormalHeader] : carHeader ? row[carHeader] : null;
      if (!matchSource) continue;
      // 表示用の一致ラベルは「車種」列（例: "10系シエンタ"）を使う。同じ車種正式名称
      // （例: "シエンタ"）でも系（世代）が違えば車種列の値が変わるため、どの系にヒットした
      // タグ行かをユーザーが判別できるようにする。車種列がない場合は一致した断片で代用する。
      const carLabel = carHeader ? row[carHeader] : null;

      const keywords = String(matchSource)
        .split(/[\/／・,、]+/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 2);

      for (const kw of keywords) {
        if (!nameRegExps.has(kw)) nameRegExps.set(kw, vehicleNameRegExp(kw));
        const nameRe = nameRegExps.get(kw);
        if (!nameRe || !nameRe.test(haystack)) continue;
        const displayLabel = carLabel || kw;
        const dedupeKey = normalizeForCompare(tag) + "|" + normalizeForCompare(displayLabel);
        if (seenTagKeyword.has(dedupeKey)) continue;
        seenTagKeyword.add(dedupeKey);
        candidates.push({
          tag: String(tag).trim(),
          category: categoryHeader ? row[categoryHeader] || "" : "",
          matchedKeyword: displayLabel,
        });
        break; // 同じタグ行につき1回計上すれば十分
      }
    }

    return candidates;
  }

  // dictConfig: { sheetName, columnMap: { 車種, 車種正式名称, カテゴリ, タグ } }
  // activeTags: ページに既に設置されている実際のタグ（除外はせず、むしろ「合っている
  // かどうかの確認」がしやすいよう候補の先頭に出す）。
  // findAllTagCandidatesの結果を、UI表示用に「近い候補」上位3件へ絞り込む
  // （APIなしの簡易推定。最終判断は人が行う前提）。
  // ---------- 車種別タグの検索（パネルの「車種別タグを検索」ボックス用） ----------
  // 画面内の情報から推測する候補（getTagCandidates）とは別に、入力した車種名に合うタグを車種別タグ表から
  // すべて探す。検索の対象は「車種」列と「車種正式名称」列だけ（表示は「車種」列）。「ランドクルーザー プラド」のように
  // 空白で区切ると、すべての語を含む行だけに絞る。
  // ひらがな/カタカナ・全角/半角・英字の大文字小文字の違いは区別しない。
  function toSearchKey(value) {
    return normalizeText(value)
      .toLowerCase()
      .replace(/[\u3041-\u3096]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0x60));
  }

  // 戻り値: [{ tag, category, car, formal, hay }]（検索のたびに表を作り直さないよう、読み込み後に1回だけ作る）
  function buildTagSearchIndex(tagWorkbook, dictConfig) {
    if (!tagWorkbook || !dictConfig) return [];
    const sheet = tagWorkbook.sheets && tagWorkbook.sheets[dictConfig.sheetName];
    const columnMap = dictConfig.columnMap || {};
    const tagHeader = columnMap["タグ"];
    if (!sheet || !tagHeader) return [];
    const carHeader = columnMap["車種"];
    const formalHeader = columnMap["車種正式名称"];
    const categoryHeader = columnMap["カテゴリ"];
    if (!carHeader && !formalHeader) return [];
    const index = [];
    const seen = new Set();
    for (const row of sheet.rows) {
      const tag = row[tagHeader];
      if (!tag) continue;
      const tagText = String(tag).trim();
      if (seen.has(tagText)) continue;
      seen.add(tagText);
      const car = carHeader ? String(row[carHeader] || "").trim() : "";
      const formal = formalHeader ? String(row[formalHeader] || "").trim() : "";
      const category = categoryHeader ? String(row[categoryHeader] || "").trim() : "";
      // 検索の対象は車種（C列）と車種正式名称（E列）だけ（カテゴリ・メーカー・タグ番号は含めない。カテゴリは表示用）。
      // 正式名称（E列）が空の行（例: クラウンエステート）も、車種（C列）の名前で見つかるようにする
      index.push({ tag: tagText, category, car, formal, hay: toSearchKey([car, formal].join(" ")) });
    }
    return index;
  }

  // 説明文に管理表の車種名が入っているかの検査用: 車種別タグ表の「車種」「車種正式名称」から、車種名らしい語
  // （「キックス」「レヴォーグ」「カローラクロス」等）を集める。管理表の「車種名」には、車種名のほかに商品の種類・色・
  // 取付位置・型式（「ダウンサス」「カーボン」「RH」「SNP16」等）も一緒に書かれていて、それらは説明文に書かれていなくても
  // 正しいため、車種名だけを見分ける手がかりとして、車種別タグ表に載っている名前だけを対象にする。
  // 戻り値: 正規化した語の配列（全角半角・大文字小文字・ひらがな/カタカナをそろえたもの。タグ表が無ければ空）。
  // 「40系」「210系」「3代目」「1シリーズ」「標準ボディ」のような世代・型式・ボディの表記や、数字・記号を含む語は、
  // 書き方がページごとに違うので入れない（かな・漢字を2文字以上含み、英字との組み合わせ「GRカローラ」までを対象にする）。
  const VEHICLE_NAME_SPLIT_RE = /[\s　\/／・,、()（）]+/;
  function buildVehicleNameTokens(tagWorkbook, dictConfig) {
    const tokens = new Set();
    buildTagSearchIndex(tagWorkbook, dictConfig).forEach((entry) => {
      [entry.car, entry.formal].forEach((name) => {
        String(name || "").split(VEHICLE_NAME_SPLIT_RE).forEach((part) => {
          const token = toSearchKey(part);
          if (token.length < 3 || !/^[a-z\u3041-\u30ff\u4e00-\u9fff]+$/.test(token)) return;
          if ((token.match(/[\u3041-\u30ff\u4e00-\u9fff]/g) || []).length < 2) return;
          if (/(系|代目|シリーズ|ボディ)$/.test(token)) return;
          tokens.add(token);
        });
      });
    });
    return Array.from(tokens);
  }

  // 管理表の車種名の中の車種名（tokens=buildVehicleNameTokensの戻り値に載っている語）を、
  // 「正規化した語 -> 管理表での表記」のMapで返す。「カローラクロス」と「カローラ」のように、別の語に
  // 含まれる語は、長い方だけにする。
  function collectVehicleNames(modelValue, tokens) {
    const required = new Map();
    normalizeText(modelValue)
      .split(/[\s　]+/)
      .filter(Boolean)
      .forEach((word) => {
        const key = toSearchKey(word);
        const matched = tokens.filter((t) => key.includes(t));
        matched
          .filter((t) => !matched.some((other) => other !== t && other.includes(t)))
          .forEach((t) => {
            if (!required.has(t)) required.set(t, word.slice(key.indexOf(t), key.indexOf(t) + t.length));
          });
      });
    return required;
  }

  // 管理表の車種名の中の車種名のうち、descriptionTextに入っていないものを、管理表に書かれている表記で返す。
  // 説明文側は、スペース（全角含む）の有無や、ひらがな/カタカナ、全角半角の違いは区別しない
  // （「レヴォーグレイバック」と「レヴォーグ レイバック」は同じ）。
  function findMissingVehicleNames(modelValue, descriptionText, tokens) {
    const haystack = toSearchKey(descriptionText).replace(/[\s　]+/g, "");
    return Array.from(collectVehicleNames(modelValue, tokens).entries())
      .filter(([token]) => !haystack.includes(token))
      .map(([, shown]) => shown);
  }

  // query: 検索ボックスの文字。空白（全角含む）区切りの語をすべて含むものを、表の並び順で返す。
  function searchTagIndex(index, query) {
    const terms = toSearchKey(query).split(/\s+/).filter(Boolean);
    if (!terms.length) return [];
    return (index || []).filter((entry) => terms.every((t) => entry.hay.includes(t)));
  }

  // ページに設置されているタグ（「【SBT00065】」の形）それぞれが、車種別タグ表のどのカテゴリ・車種（型式）の
  // タグかを調べる（パネルの「車種別タグが設置されています」の表示用）。index: buildTagSearchIndexの戻り値。
  // 戻り値: [{ token, label }]。labelは「内装用品 - 210系 カローラ」の形（カテゴリ・車種のどちらかが空ならあるほうだけ）。
  // タグ表に載っていないタグは「車種別タグ表に載っていません」。タグ表が読み込まれていない（indexが空）ときは、
  // 載っているかどうかを判断できないため、labelは空文字にする。
  function describeInstalledTags(tokens, index) {
    const strip = (t) => normalizeForCompare(String(t).replace(/[【】]/g, ""));
    const byTag = new Map();
    (index || []).forEach((entry) => {
      const key = strip(entry.tag);
      if (!byTag.has(key)) byTag.set(key, entry);
    });
    return (tokens || []).map((token) => {
      if (!byTag.size) return { token, label: "" };
      const entry = byTag.get(strip(token));
      if (!entry) return { token, label: "車種別タグ表に載っていません" };
      return { token, label: [entry.category, entry.car || entry.formal].filter(Boolean).join(" - ") };
    });
  }

  function getTagCandidates(text, tagWorkbook, dictConfig, activeTags) {
    const candidates = findAllTagCandidates(text, tagWorkbook, dictConfig, []);
    if (!candidates.length) return candidates;

    const activeSet = new Set((activeTags || []).map((t) => normalizeForCompare(t)));
    const haystack = normalizeText(text).toLowerCase();
    const guessedCategory = guessCategoryFromText(haystack);

    candidates.sort((a, b) => {
      // 1. 既にページに設置されているタグを最優先で先頭に出す（合っているか一目で確認できるように）
      const aActive = activeSet.has(normalizeForCompare(a.tag)) ? 0 : 1;
      const bActive = activeSet.has(normalizeForCompare(b.tag)) ? 0 : 1;
      if (aActive !== bActive) return aActive - bActive;
      // 2. 車種名一致だけだと車種内の全カテゴリ（10件以上）が候補に出て多すぎるため、
      // 商品名・説明文の中にカテゴリを推測できるキーワード（「シートレール」→内装用品 等）が
      // あればそのカテゴリを優先する。
      if (guessedCategory) {
        const aMatch = normalizeForCompare(a.category) === normalizeForCompare(guessedCategory) ? 0 : 1;
        const bMatch = normalizeForCompare(b.category) === normalizeForCompare(guessedCategory) ? 0 : 1;
        if (aMatch !== bMatch) return aMatch - bMatch;
      }
      return 0;
    });
    return candidates.slice(0, 3);
  }

  function parseItemTags(rawValue) {
    if (!rawValue) return [];
    return String(rawValue)
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean);
  }

  // 車種別タグ（★リストの「タグ」列、"【SBT00137】"のような表記）は、実際には
  // 非製品属性タグ／商品タグの入力欄ではなく、各説明文・フリースペースの本文に
  // 「タグ1：【SBT00137】」のように手打ちで挿入する運用になっている。そのため
  // 【】で囲まれた英数字コードを本文からキーワードとして拾う。
  const TAG_TOKEN_RE = /【([A-Za-z0-9]+)】/g;

  function extractTagTokens(text) {
    if (!text) return [];
    const tokens = [];
    const re = new RegExp(TAG_TOKEN_RE.source, "g");
    let m;
    while ((m = re.exec(text))) {
      tokens.push(m[0]);
    }
    return tokens;
  }

  // 車種別タグが手打ちで挿入される可能性のある項目一覧（楽天・Yahoo!それぞれ）
  const VEHICLE_TAG_RAKUTEN_KEYS = ["楽天PC用商品説明文", "楽天スマホ用商品説明文"];
  const VEHICLE_TAG_YAHOO_KEYS = [
    "ヤフー商品情報",
    "Yahooフリースペース1",
    "Yahooフリースペース2",
    "Yahooフリースペース3",
    "ヤフー商品説明",
    "Yahooスマートフォン用フリースペース",
  ];

  // ページ本文（楽天・Yahoo!の各説明文/フリースペース）に実際に書かれている車種別タグを
  // 重複なく抽出する。tag_missing/tag_extra・推奨候補との突き合わせチェックで使う。
  function findActualVehicleTags(domValues) {
    const keys = VEHICLE_TAG_RAKUTEN_KEYS.concat(VEHICLE_TAG_YAHOO_KEYS);
    const text = keys.map((k) => domValues[k] || "").join("\n");
    return Array.from(new Set(extractTagTokens(text)));
  }

  // 指定したタグ（【SBT…】の形）が実際に書かれている欄（説明文・フリースペース）の項目名を返す
  // （複数あれば先頭のタグが入っている最初の欄。どこにも無ければnull）。
  // タグは「商品タグ」の入力欄ではなく説明文の本文に書く運用なので、指摘をクリックしたときに
  // 移動・強調する先は、実際にタグが入っているその欄にする。
  function findVehicleTagField(domValues, tokens) {
    const keys = VEHICLE_TAG_RAKUTEN_KEYS.concat(VEHICLE_TAG_YAHOO_KEYS);
    for (const token of tokens || []) {
      const key = keys.find((k) => extractTagTokens(domValues && domValues[k]).includes(token));
      if (key) return key;
    }
    return null;
  }

  // 車種別タグが最低限入っているかの案内表示用ステータス（レッド/イエロー判定はしない、
  // 単なる情報メッセージ用）。楽天はPC用商品説明文とスマホ用商品説明文の両方に、Yahoo!は
  // 商品情報／フリースペース1〜3／商品説明／スマートフォン用フリースペースのいずれか1つに
  // タグが書かれていればOKとする（同じタグが両方の欄に書いてあるだけでも構わない。
  // 大事なのは「必要な欄それぞれにタグが入っているか」であって、別々のタグが2種類
  // 必要という意味ではない）。★リストはすべての車種を網羅しているわけではないため、
  // 満たさない場合でもエラー扱いにはしない。
  function getVehicleTagStatus(domValues) {
    const rakutenFieldsWithTag = VEHICLE_TAG_RAKUTEN_KEYS.filter((k) => extractTagTokens(domValues[k]).length > 0).length;
    const yahooFieldsWithTag = VEHICLE_TAG_YAHOO_KEYS.filter((k) => extractTagTokens(domValues[k]).length > 0).length;
    return {
      rakutenOk: rakutenFieldsWithTag >= VEHICLE_TAG_RAKUTEN_KEYS.length,
      yahooOk: yahooFieldsWithTag >= 1,
      tags: findActualVehicleTags(domValues),
    };
  }

  const RAKUTEN_HOST_RE = /rakuten\.(co\.jp|ne\.jp)/i;
  const YAHOO_HOST_RE = /(yahoo\.co\.jp|yimg\.jp)/i;

  function findUrlsMatching(text, hostRe) {
    if (!text) return [];
    const urlRe = /https?:\/\/[^\s"'<>)]+/g;
    const found = [];
    let m;
    while ((m = urlRe.exec(text))) {
      if (hostRe.test(m[0])) found.push(m[0]);
    }
    return found;
  }

  // する蔵側の「制限文字数」は半角=1バイト・全角=2バイト換算のバイト数で判定されている
  // （実際のエラー: Yahoo!商品名131バイト/楽天商品名279バイトの実測値と一致することを
  // 確認済み）。半角の範囲はASCII全域(コードポイント0x7E以下)と半角カタカナ(U+FF61〜U+FF9F)。
  function calcDisplayByteLength(text) {
    let bytes = 0;
    for (const ch of String(text || "")) {
      const code = ch.codePointAt(0);
      bytes += code <= 0x7e || (code >= 0xff61 && code <= 0xff9f) ? 1 : 2;
    }
    return bytes;
  }

  function isZeroOrEmpty(value) {
    if (value === undefined || value === null || value === "") return true;
    const n = normalizeForCompare(value);
    return n === "" || n === "0";
  }

  // セット商品（1.通販する蔵の商品マスター作成マニュアル [3]セットフラグが「セット」="1"の
  // 商品）は、以下の項目が単品商品と入力ルールが異なるため、管理表の「SKU」「品番」列との
  // 完全一致チェックの対象から外す（2026年8月のページ作成担当者からのフィードバック、および
  // 各マニュアルより確認済み）:
  //  - 楽天カタログID: 3-1.楽天市場ページ作成マニュアル[19]/[1]より、セット構成のメインである
  //    「単品」のJANコードを入力する運用のため、管理表の「SKU」（セット全体を表す値）とは
  //    そもそも一致しない
  //  - ヤフーJANコード: 4-1.Yahoo!ショッピングページ作成マニュアル[11]より、セット商品は
  //    正規JANコードが無いため空白で登録する
  //  - Yahoo製品コード: 4-1.Yahoo!ショッピングページ作成マニュアル[13]より、セットの場合は
  //    空白で登録する
  const SET_EXEMPT_EQUALITY_KEYS = new Set(["楽天カタログID", "ヤフーJANコード", "Yahoo製品コード"]);

  // セットフラグがまだ「非セット」のページ（セット構成の登録は楽天・Yahoo!の登録のあとに行う手順のため）でも、
  // 管理表のSKU欄が代表の単品の品番になっている商品は、この項目に代表の単品のSKU（JANコード）を入れるのが正しい。
  const REPRESENTATIVE_SKU_KEYS = new Set(["楽天カタログID", "ヤフーJANコード"]);

  function isSetProduct(domValues) {
    return !!domValues && domValues["セットフラグ"] === "1";
  }

  // セット商品らしいのに、セットフラグが「非セット」のままになっていないかの確認用（4b-0）。
  // セット商品らしさは、次の2つで判断する。
  //  ・自社品番に、ハイフンで区切った「set」「2set」「set1」がある（例: speasy-bac-ke18r-set）
  //  ・商品名（基本情報・楽天・Yahoo!）に、「2個セット」「2set」のような、数量つきのセットの書き方がある
  // ただし、管理表の品番・シリーズ・内容に「セット」と書かれているときは、商品名の「セット」はメーカーの正式な名称
  // （例: 「LHSスプリングSet＆KIT」「アシストグリップ 2個セット」「ヘッドセット」）とみなして、商品名は根拠にしない。
  // これらは単品の商品のことが多く（管理表の約3%）、そのまま知らせると誤りになるため。自社品番の根拠は、これとは関係なく使う。
  // 商品名に「2個セット」と数量があるものは確かなセット、「セット」とだけあるものは、管理表に記載が無いときだけ対象にする。
  const SET_QUANTITY_WORD_RE = /(?:^|[^0-9a-z.])((?:[2-9]|[1-9]\d)\s*(?:個|本|枚|組|台|足|脚|ヶ|ケ|コ)?\s*(?:セット|set)(?![a-z]))/;
  // 「リセット」「プリセット」「オフセット」「インセット」「アセット」「セットアップ」等は、セットの意味ではない
  const SET_BARE_WORD_RE = /(?<!オフ|イン|リ|プリ|ア)セット(?!アップ|アッパー|バック)|(?<![a-z])set(?![a-z])/;
  const SET_NAME_FIELDS = [
    { key: "商品名", label: "商品名" },
    { key: "楽天商品名", label: "楽天の商品名" },
    { key: "Yahoo商品名", label: "Yahoo!の商品名" },
  ];

  function normalizeForSetWord(value) {
    if (value === null || value === undefined) return "";
    return halfWidthKatakanaToFullWidth(toHalfWidth(String(value))).toLowerCase();
  }

  // セット商品らしい根拠を、「…とあります」の文にして返す（無ければ空配列）
  function findSetLikeEvidence(domValues, managementMatch) {
    const evidence = [];
    const code = String((domValues && domValues["自社品番"]) || "").trim();
    const codeSegment = code.toLowerCase().split("-").find((seg) => /^\d*set\d*$/.test(seg));
    if (codeSegment) evidence.push(`自社品番「${code}」に「${codeSegment}」`);

    let managementHasSetWord = false;
    if (managementMatch && managementMatch.row) {
      managementHasSetWord = ["品番", "シリーズ", "車種名"].some((key) => {
        const header = managementMatch.columnMap && managementMatch.columnMap[key];
        return !!header && SET_BARE_WORD_RE.test(normalizeForSetWord(managementMatch.row[header]));
      });
    }
    if (managementHasSetWord) return evidence;
    const labelsByWord = new Map();
    for (const field of SET_NAME_FIELDS) {
      const text = normalizeForSetWord(domValues && domValues[field.key]);
      if (!text) continue;
      const quantity = text.match(SET_QUANTITY_WORD_RE);
      let word = quantity ? quantity[1].replace(/\s+/g, "") : "";
      if (!word) {
        const bare = text.match(SET_BARE_WORD_RE);
        if (bare) word = bare[0];
      }
      if (!word) continue;
      if (!labelsByWord.has(word)) labelsByWord.set(word, []);
      labelsByWord.get(word).push(field.label);
    }
    for (const [word, labels] of labelsByWord) evidence.push(`${labels.join("・")}に「${word}」`);
    return evidence;
  }

  // SKU情報の「メーカーサイズ」に入れる登録日（YYYY/MM/DD）を今日の日付で作る
  // （1.通販する蔵の商品マスター作成マニュアル sku_data [9]メーカーサイズより）
  function formatTodayForMakerSize() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}/${m}/${day}`;
  }

  // urlTemplates: { rakuten: "https://.../{code}", yahoo: "https://.../{code}" }
  function buildMallUrl(template, companyCode) {
    if (!template || !companyCode) return null;
    return template.replace("{code}", companyCode);
  }

  // 検出結果の入れ物と、それに追加するaddFindingを作る（runChecks・runSubpageChecksで共用）。
  // severityKeyは重大度設定（severityMap）を引くためのキー。copy_residue_商品名のような
  // 合成キー（key）は一覧表示や該当箇所へのスクロールのために別々にしているだけなので、
  // 重大度は元の項目名（severityKey、省略時はkeyそのもの）で引く。
  // severityMap[severityKey]が"none"の場合はユーザーがこのチェックを無効化しているので
  // 検出結果自体を出さない。
  // targetKey（=severityKey||key）はcontent.js側で該当箇所へスクロールする際、
  // fieldMapを直接引くためのキーとしても使う（合成キーからの逆算に頼らないようにする）。
  // addOkは、別画面（SKU別 商品情報・商品属性設定・セット構成）が正しく設定されていたことを
  // 示すグリーン表示（severity: "ok"）。重大度設定の対象外で、レッド/イエローの件数・登録ボタンの
  // ロック・実績ログには含めない。
  function createFindingCollector(severityMap) {
    const findings = [];
    function addFinding(key, message, fallbackSeverity, extra, severityKey) {
      const resolvedSeverityKey = severityKey || key;
      const configured = severityMap && severityMap[resolvedSeverityKey];
      if (configured === "none") return;
      findings.push(
        Object.assign(
          {
            key,
            targetKey: resolvedSeverityKey,
            severity: configured || fallbackSeverity || "yellow",
            message,
          },
          extra || {}
        )
      );
    }
    function addOk(key, message, extra) {
      findings.push(Object.assign({ key, targetKey: key, severity: "ok", message }, extra || {}));
    }
    return { findings, addFinding, addOk };
  }

  // domValues: { logicalKey: string値 }（フィールドマッピングに従いcontent.js側で取得済み）
  // copySourceMatch: managementMatchの「コピー元」列の値（コピー元商品の自社品番）で
  //   findManagementRowを引いた結果（コピー元商品自体の管理表行）。無ければnull。
  // equalityPairs: [{ domKey, mgmtKey, isAmount }] DOM項目と管理表の列論理名の対応
  // fixedRuleChecks: [{ domKey, expectedValue, expectedChecked, message }] 新規登録時の固定ルール
  // freeTextKeys: { rakuten: [logicalKey...], yahoo: [logicalKey...] } 自由テキスト系の論理キー
  // urlTemplates: { rakuten, yahoo } 正しいモールURLのひな形（{code}が自社品番に置き換わる）
  // rakutenSubpages / setComposition: 別画面の保存済みの内容（content.jsで読み込んだもの。7.を参照）
  function runChecks(params) {
    const {
      domValues,
      managementMatch,
      copySourceMatch,
      siblingPartNumbers,
      requiredTags,
      actualVehicleTags,
      tagCandidateCodes,
      severityMap,
      equalityPairs,
      fixedRuleChecks,
      freeTextKeys,
      copySourceLogicalKeys,
      representativeMatch,
      setComponentMatches,
      partNumberContext,
      findOtherProductBySku,
      vehicleNameTokens,
      urlTemplates,
      rakutenSubpages,
      attributeRules,
      setComposition,
    } = params;

    const { findings, addFinding, addOk } = createFindingCollector(severityMap);

    // 0. 楽天・Yahoo!の商品名の色・左右・前後の食い違い（管理表が見つからなくても確認できる。
    // 下の1d.で同じ語を二重に指摘しないよう、指摘した語を覚えておく）
    const reportedNameAttributes = checkNameAttributeConflicts(domValues, severityMap, addFinding);

    // 1. 完全一致（正規化比較・管理表の列マッピングに基づく明示的な組み合わせ）
    const isSet = isSetProduct(domValues);
    // セット商品の構成品（単品）のSKU（JANコード）。楽天のカタログIDには、代表となる単品のJANコードを入れる。
    const componentSkus = collectComponentSkus(
      [].concat(representativeMatch ? [representativeMatch] : [], setComponentMatches || []),
      false
    );
    if (managementMatch) {
      for (const pair of equalityPairs || []) {
        if (isSet && SET_EXEMPT_EQUALITY_KEYS.has(pair.domKey)) {
          // セット商品の管理表のSKU（セット全体の値）とは比べないが、楽天のカタログIDは、代表となる単品のJANコードが
          // 分かるとき（管理表のSKU欄が単品の品番、または品番が「A 2set」「A+B」の書き方で構成品がすべて管理表にある）は、
          // それと合っているかを確認する。分からないときは、今までどおり何も確認しない。
          if (pair.domKey === "楽天カタログID") {
            const jans = componentSkus.filter((c) => /^\d{8}(\d{5})?$/.test(normalizeForCompare(c.sku)));
            const actualId = domValues["楽天カタログID"];
            if (jans.length && !jans.some((c) => valuesEqual(actualId, c.sku))) {
              const list = jans.map((c) => `単品「${c.code}」のSKU「${c.sku}」`).join("、");
              addFinding(
                "楽天カタログID",
                `セット商品の「楽天カタログID」が、代表となる単品のJANコードと一致しません（ページ: ${actualId === undefined || actualId === null || actualId === "" ? "(空欄)" : actualId} / ${jans.length > 1 ? "正しい値（どれか1つ）: " : "正しい値: "}${list}）。セット商品の楽天カタログIDには、管理表のセット用のSKUではなく、代表となる単品のJANコードを入れます`,
                "red",
                { copyValue: jans[0].sku }
              );
            }
          }
          continue;
        }
        const header = managementMatch.columnMap[pair.mgmtKey];
        if (!header) continue; // 列マッピング未設定の項目はスキップ
        let expected = managementMatch.row[header];
        // 「-」等、1以上の数字として読めない値は0（加算・追加なし）とみなしてよい項目
        // （例: 特別加算金が無い場合に「-」と表記される等）
        if (pair.treatNonPositiveAsZero) {
          const n = Number(normalizeForCompare(expected));
          if (!(Number.isFinite(n) && n >= 1)) expected = "0";
        }
        const actual = domValues[pair.domKey];

        if (pair.treatNonPositiveAsZero && isZeroOrEmpty(expected)) {
          // treatNonPositiveAsZeroは「管理表が '-' 等の非数値表記＝加算なし」を0として扱うための
          // ものであり、expectedが0であること自体は確定した正しい期待値。そのため下のオープン
          // 価格向けスキップ処理（期待値が不明なため比較を諦める）の対象にはせず、ここで
          // 「ページ側も空欄/0になっているか」を直接検証する（管理表が0なのにページに金額が
          // 残っていても指摘されなかった問題の修正）。
          if (!isZeroOrEmpty(actual)) {
            addFinding(
              pair.domKey,
              `「${pair.domKey}」が管理表の「${pair.mgmtKey}」(加算なし)と一致しません（ページ: ${actual} / 管理表: 加算なし）`,
              "red",
              { copyValue: "0" }
            );
          }
          continue;
        }

        if (isZeroOrEmpty(expected)) {
          // オープン価格等で管理表の定価税抜/定価税込自体が空欄/0の場合、対応する
          // 「メーカー希望小売価格」「ヤフー定価」がページ上でも空欄なのは正しい状態
          // （要確認の対象ではない）。3-1.楽天市場ページ作成マニュアル/4-1.Yahoo!ショッピング
          // ページ作成マニュアルの[5]定価より。
          if (
            (pair.domKey === "メーカー希望小売価格" || pair.domKey === "ヤフー定価") &&
            isZeroOrEmpty(actual)
          ) {
            continue;
          }
          // 管理表のSKUが空欄で比べられなくても、楽天のカタログIDに他の商品のSKU（JANコード）が入っていたら気づけるようにする
          if (pair.domKey === "楽天カタログID" && !isZeroOrEmpty(actual) && findOtherProductBySku) {
            const owner = findOtherProductBySku(actual);
            if (owner) {
              addFinding(
                "楽天カタログID",
                `「楽天カタログID」に、他の商品「${owner}」のSKU（JANコード）「${actual}」が入っています。この商品の管理表のSKUが空欄のため正しい値は分かりませんが、コピー元の値が残っていないか確認してください`,
                "red"
              );
            }
          }
          if (pair.isAmount) {
            // 金額は超重要項目。管理表が空欄/0の場合は差異チェックではなく要確認として報告する
            addFinding(
              pair.domKey,
              `「${pair.domKey}」に対応する管理表「${pair.mgmtKey}」が空欄または0です。金額は超重要項目のため管理者に確認してください`,
              "red"
            );
          }
          continue;
        }

        if (!valuesEqual(actual, expected)) {
          // セット商品の管理表のSKU欄が単品の品番のとき（例:「bac-hn19r」）は、その単品のSKU（JANコード）が正しい値
          let representativeSku = null;
          let representativeCode = "";
          if (representativeMatch && REPRESENTATIVE_SKU_KEYS.has(pair.domKey)) {
            const repHeader = representativeMatch.columnMap[pair.mgmtKey];
            const repValue = repHeader ? representativeMatch.row[repHeader] : null;
            if (!isZeroOrEmpty(repValue)) {
              representativeSku = repValue;
              const repCodeHeader = representativeMatch.columnMap["自社品番"];
              representativeCode = repCodeHeader ? String(representativeMatch.row[repCodeHeader] || "") : "";
            }
          }
          if (representativeSku !== null && valuesEqual(actual, representativeSku)) continue;
          // 品番が「A 2set」「A+B」の書き方で、構成品がすべて管理表にあるセット商品は、構成品のSKU（JANコード）も正しい値
          if (REPRESENTATIVE_SKU_KEYS.has(pair.domKey) && componentSkus.some((c) => valuesEqual(actual, c.sku))) continue;
          // Yahoo!のJANコードは、管理表のSKUが13桁の数字でない場合（セット商品等）は空欄でよい
          // （ページ作成手順書の「正規JAN・・・管理表のSKUが13桁の数字じゃない場合はこの項目は空欄でOK」より）
          if (pair.domKey === "ヤフーJANコード" && isZeroOrEmpty(actual) && !/^\d{13}$/.test(normalizeForCompare(expected))) continue;
          const expectedDisplay = pair.isAmount ? formatAmountForDisplay(expected) : expected;
          const actualDisplay = actual === undefined || actual === null || actual === "" ? "(空欄)" : actual;
          if (representativeSku !== null) {
            addFinding(
              pair.domKey,
              `「${pair.domKey}」が管理表の「${pair.mgmtKey}」と一致しません（ページ: ${actualDisplay} / 管理表: ${expectedDisplay}）。管理表のSKUは単品${representativeCode ? `「${representativeCode}」` : ""}の品番のため、セット商品の${pair.domKey}にはその単品のSKU「${representativeSku}」を入れます`,
              "red",
              { copyValue: representativeSku }
            );
            continue;
          }
          addFinding(
            pair.domKey,
            `「${pair.domKey}」が管理表の「${pair.mgmtKey}」と一致しません（ページ: ${actualDisplay} / 管理表: ${expectedDisplay}）`,
            "red",
            { copyValue: expectedDisplay }
          );
        }
      }

      // 1a-2. 送料区分（税込3980円以上で送料無料、未満で送料別になっている必要がある）。
      // 管理表の「売価税込」を判定基準にする（楽天・Yahoo!とも同じ実売価を前提とする）。
      const shippingSaleTaxHeader = managementMatch.columnMap["売価税込"];
      const shippingSaleTaxValue = shippingSaleTaxHeader ? managementMatch.row[shippingSaleTaxHeader] : null;
      if (!isZeroOrEmpty(shippingSaleTaxValue)) {
        const salePrice = Number(normalizeForCompare(shippingSaleTaxValue));
        const isFreeShipping = salePrice >= 3980;

        // 楽天: postage_flg（0=送料別 / 1=送料込）
        const rakutenPostageFlg = domValues["楽天送料区分"];
        const expectedRakutenFlg = isFreeShipping ? "1" : "0";
        if (rakutenPostageFlg !== expectedRakutenFlg) {
          const rakutenLabel =
            rakutenPostageFlg === "1" ? "送料込" : rakutenPostageFlg === "0" ? "送料別" : "(未設定)";
          addFinding(
            "楽天送料区分",
            `税込売価${salePrice}円は「${isFreeShipping ? "3980円以上" : "3980円未満"}」のため、楽天の送料は「${isFreeShipping ? "送料込" : "送料別"}」にする必要があります（現在: ${rakutenLabel}）`,
            "red"
          );
        }

        // Yahoo!: 重量（実際は送料コード。0=送料別扱い/1=送料無料扱い）と送料無料（delivery。0=なし/1=送料無料）
        const expectedYahooWeight = isFreeShipping ? "1" : "0";
        if (normalizeForCompare(domValues["Yahoo重量"]) !== expectedYahooWeight) {
          addFinding(
            "Yahoo重量",
            `税込売価${salePrice}円は「${isFreeShipping ? "3980円以上" : "3980円未満"}」のため、Yahoo!の「重量」は${expectedYahooWeight}にする必要があります（現在の値: ${domValues["Yahoo重量"] || "(空欄)"}）`,
            "red"
          );
        }
        const expectedYahooDelivery = isFreeShipping ? "1" : "0";
        if (domValues["Yahoo送料無料"] !== expectedYahooDelivery) {
          const yahooDeliveryLabel = domValues["Yahoo送料無料"] === "1" ? "送料無料" : domValues["Yahoo送料無料"] === "0" ? "なし" : "(未設定)";
          addFinding(
            "Yahoo送料無料",
            `税込売価${salePrice}円は「${isFreeShipping ? "3980円以上" : "3980円未満"}」のため、Yahoo!の「送料無料」は「${isFreeShipping ? "送料無料" : "なし"}」にチェックする必要があります（現在: ${yahooDeliveryLabel}）`,
            "red"
          );
        }
      }

      // ルールブックNo.6/17: 商品名が文字数（バイト数）制限を超える場合、型式（最低1つを残す）や
      // 取付位置・原産国などの付随情報は「■検索ワード」として商品説明欄に移してよいことになって
      // いる。一方、車種名・メーカー名自体は文字数オーバーだろうと商品名（タイトル）に必須で、
      // 移動は認められていない。そのため1b/1cでは、型式・付随情報（60系・4WD・RN105等、半角
      // 英数字を含む語）だけ商品名側に加えて同じモールの説明文（検索ワードの置き場所）も検索範囲に
      // 含めて許容し、車種名・メーカー名（半角英数字を含まない全角カナ・漢字表記の語）は商品名側
      // だけを見て、説明文にあっても見逃さないようにする。まとめて含まれているかだけでなく語単位で
      // 判定するのは、「ハイラックス 30系 40系...150系」のような複数の型式のうち一部だけを検索
      // ワード欄に移した場合でも対応できるようにするため。
      // （既知の限界: 車種名自体が半角英数字表記のみのメーカー（例:アウディのA3等）で、かつ他に
      // 型式が併記されていない場合は、この判定では車種名側も移動許容扱いになってしまう。現状の
      // 実データは車種名が全角カナ表記のメーカーのみのため問題にならないが、該当メーカーを扱う
      // ようになった場合は別途対応が必要）
      // 管理表では英語表記（例:"LOW"）、する蔵側では対応するカタカナ表記（例:"ロー"）で
      // 運用されている語の辞書。表記ゆれで一致しなくなるのを防ぐため、該当語については
      // どちらの表記で書かれていても一致とみなす（新しいケースが見つかり次第追加する）。
      const WORD_ALIAS_MAP = {
        low: ["ロー"],
        high: ["ハイ"],
        standard: ["スタンダード"],
        mid: ["ミドル"],
        middle: ["ミドル"],
        full: ["フル"],
        semi: ["セミ"],
        long: ["ロング"],
        short: ["ショート"],
        wide: ["ワイド"],
        narrow: ["ナロー"],
        custom: ["カスタム"],
        sport: ["スポーツ"],
        sports: ["スポーツ"],
        racing: ["レーシング"],
        front: ["フロント"],
        rear: ["リア"],
      };

      // alwaysAllowFreeText: true にすると、英数字を含まない語（車種名・メーカー名等）も
      // freeText側を見て許容する。1b/1c（車種名は商品名本体に残っていてほしい）では既定の
      // false のまま呼び出し、1d（モール間の商品名差異チェックはどちらの語も文字数都合で
      // 移動しうる）でのみ true を渡す。
      const MODEL_LIST_SEPARATOR_RE = /[\/,、.]/;
      function findMissingWords(needle, mainText, freeText, alwaysAllowFreeText) {
        // 表示用に元の大文字小文字を保ったまま単語分割し、判定だけ小文字化して行う
        const originalWords = normalizeText(needle).split(/[\s　]+/).filter(Boolean);
        const mainSpace = normalizeText(mainText).toLowerCase();
        const searchSpace = mainSpace + " " + normalizeText(freeText).toLowerCase();
        // 商品名の語の途中にスペースを入れている（「レヴォーグレイバック」→「レヴォーグ レイバック」。
        // 検索に引っかかりやすくするための書き方）場合も同じ語とみなすため、スペースを除いた文章でも探す。
        // 短い語（3文字以下）は、別々の語をまたいで偶然一致してしまうおそれがあるので対象にしない。
        const removeSpaces = (text) => text.replace(/[\s　]+/g, "");
        const mainCompact = removeSpaces(mainSpace);
        const searchCompact = removeSpaces(searchSpace);
        const MIN_LENGTH_IGNORING_SPACES = 4;
        const isWordFound = (w) => {
          const isRelocatable = alwaysAllowFreeText || /[0-9a-zA-Z]/.test(w);
          const space = isRelocatable ? searchSpace : mainSpace;
          if (space.includes(w)) return true;
          if (w.length >= MIN_LENGTH_IGNORING_SPACES && (isRelocatable ? searchCompact : mainCompact).includes(w)) return true;
          const aliases = WORD_ALIAS_MAP[w];
          return Boolean(aliases && aliases.some((alias) => space.includes(normalizeText(alias).toLowerCase())));
        };
        // 見つからなかった語の表示用テキスト（見つかった語はnull）
        const missingTexts = originalWords.map((originalWord) => {
          if (isWordFound(originalWord.toLowerCase())) return null;
          // 管理表の車種名は「AZSH38W/AZSH39W」「ZVG13,ZVG16,MXGH15」「PA2AS.PB3AS」のように型式を
          // スラッシュ・カンマ（全角カンマ・読点も）・ピリオドでつないで1語で書かれるが、商品名側は
          // 「AZSH38W / AZSH39W」「ZVG13 ZVG16 MXGH15」「PA2AS PB3AS」のようにスペースを入れて書くことが多い。
          // そのままでは見つからなくても、区切りで分けた各部分がそれぞれ含まれていれば一致とみなし、
          // 含まれていない部分だけを欠落として返す。「R7/5」のような1文字の数字を含む語は、分けると
          // 何にでも一致してしまうので対象にしない（各部分が2文字以上のときだけ分ける）。ピリオドは小数
          // （「10.50」等）にも使われるため、各部分に数字以外の文字（型式の英字等）がある場合だけ分ける。
          // 全角カンマ・全角ピリオドはnormalizeTextで半角になっている。
          const parts = originalWord.split(MODEL_LIST_SEPARATOR_RE).filter(Boolean);
          const dottedNumbersOnly = originalWord.includes(".") && parts.some((p) => !/\D/.test(p));
          if (parts.length >= 2 && parts.every((p) => p.length >= 2) && !dottedNumbersOnly) {
            const missingParts = parts.filter((p) => !isWordFound(p.toLowerCase()));
            return missingParts.length ? missingParts.join(originalWord.match(MODEL_LIST_SEPARATOR_RE)[0]) : null;
          }
          return originalWord;
        });
        // 「Strut Tower Bar」のように連続する複数語がまとめて欠落している場合、
        // 単語ごとに個別表示すると「strut、tower、bar」のように句読点で区切られた
        // 単語の羅列に見えて分かりにくいため、連続する欠落語は元の並びのまま
        // 1つのフレーズとして結合して返す。
        const result = [];
        let buffer = [];
        missingTexts.forEach((missingText) => {
          if (missingText !== null) {
            buffer.push(missingText);
          } else if (buffer.length) {
            result.push(buffer.join(" "));
            buffer = [];
          }
        });
        if (buffer.length) result.push(buffer.join(" "));
        return result;
      }

      // 楽天・Yahoo!どちらの説明文（＝検索ワード欄の置き場所）に移されていても許容できるよう、
      // 商品名／商品名略称（モールに紐づかない共通項目）のチェックでは両モール分をまとめて見る。
      const allFreeText = [
        ...((freeTextKeys && freeTextKeys.rakuten) || []),
        ...((freeTextKeys && freeTextKeys.yahoo) || []),
      ]
        .map((k) => domValues[k] || "")
        .join(" ");

      // 1b. シリーズ整合性（ソフトチェック）: 管理表のシリーズ名が商品名（＋各モールの説明文）に
      // 含まれているか
      const seriesHeader = managementMatch.columnMap["シリーズ"];
      const seriesValue = seriesHeader ? managementMatch.row[seriesHeader] : null;
      if (seriesValue && String(seriesValue).trim()) {
        const missingWords = findMissingWords(seriesValue, domValues["商品名"] || "", allFreeText);
        if (missingWords.length) {
          addFinding(
            "シリーズ整合性",
            `商品名に管理表のシリーズ「${seriesValue}」の一部（${missingWords.join("、")}）が見当たりません。本当にその商品名でよいか管理表を確認してください（文字数の都合で検索ワード欄等に移した場合は、そちらに含まれているか確認してください）`,
            "yellow"
          );
        }
      }

      // 1c. 車種名整合性（ソフトチェック）: 管理表の車種名が各モールの商品名（＋同じモールの
      // 説明文）に含まれているか。楽天・Yahoo!それぞれ実際のページタイトルになる項目
      // （楽天商品名／Yahoo商品名）は個別に編集されるため、片方だけ車種名の更新を忘れている
      // ケース（コピー元の車種のまま）を見つけられるよう、モールごとに別々にチェックする。
      // （PC版/スマホ版の説明文同士は、車種名という1キーワードだけでは型式・年式・注意書き等の
      // 更新漏れまでは拾えないため、下の2d.でHTMLタグを除いたテキスト全体を比較する方式にした）
      const modelHeader = managementMatch.columnMap["車種名"];
      const modelValue = modelHeader ? managementMatch.row[modelHeader] : null;
      if (modelValue && String(modelValue).trim()) {
        // 楽天商品名／Yahoo商品名は「商品名をコピー」ボタンで商品名を初期値にしてから個別編集する
        // 欄のため、編集不要な商品では空欄のまま運用されていることがある。空欄の場合はこのチェック
        // 自体が丸ごとスキップされ、管理表の車種名を何に変えても検知できなくなってしまうため、
        // 2c（商品タイプ整合性チェック）と同様に商品名へフォールバックする。
        // 商品名・商品名略称自体は「取付位置」等の詳細を省いたざっくりした表記で運用されており、
        // 車種名の一部が無くても正しい状態であることが多いため独立チェックの対象にはしない
        // （フォールバック用途にのみ使う。ページ作成担当者からのフィードバックより）。
        const modelTargets = [
          { key: "楽天商品名", nameKeys: ["楽天商品名", "商品名"], label: "楽天の商品名", freeText: allFreeText },
          { key: "Yahoo商品名", nameKeys: ["Yahoo商品名", "商品名"], label: "Yahoo!の商品名", freeText: allFreeText },
        ];
        for (const target of modelTargets) {
          const text = target.nameKeys.map((k) => domValues[k] || "").find((v) => v) || "";
          if (!text) continue;
          const missingWords = findMissingWords(modelValue, text, target.freeText);
          if (missingWords.length) {
            addFinding(
              `model_name_mismatch_${target.key}`,
              `${target.label}に管理表の車種名「${modelValue}」の一部（${missingWords.join("、")}）が見当たりません。コピー元の車種のまま更新し忘れていないか確認してください（文字数の都合で検索ワード欄等に移した場合は、そちらに含まれているか確認してください）`,
              "yellow",
              {},
              target.key
            );
          }
        }

        // 1c-2. 説明文の車種名: 商品名と同じく、管理表の車種名が説明文にも入っているか。コピー元の商品の説明文
        // （車種・型式・年式などの適合情報）を直し忘れたまま、商品名だけ新しい車種に直していると、PC版とスマホ版の
        // 両方が古いままの場合は、下の2d.のPC版/スマホ版の差異では見つけられないため。
        // 管理表の車種名には商品の種類・色・型式なども書かれていて、説明文に無くても正しいため、車種別タグ表に
        // 載っている車種名（キックス等）だけを調べる。タグ表が読み込まれていなければ調べない。
        // 説明文はモールごとに、PC用とスマホ用をまとめて見る（楽天はPC用の適合表がPC用販売説明文にあることがある。
        // PC用とスマホ用の片方だけが古い場合は、2d.のPC版/スマホ版の差異が指摘する）。まだ書いていなければ調べない。
        if (vehicleNameTokens && vehicleNameTokens.length) {
          const descriptionModelTargets = [
            {
              label: "楽天の説明文（PC用・スマホ用）",
              keys: ["楽天PC用商品説明文", "楽天PC用販売説明文", "楽天スマホ用商品説明文"],
              findingKey: "desc_model_missing_楽天",
              targetKey: "楽天PC用商品説明文",
            },
            {
              label: "Yahoo!の説明文（商品説明・スマートフォン用フリースペース）",
              keys: ["ヤフー商品説明", "Yahooスマートフォン用フリースペース"],
              findingKey: "desc_model_missing_Yahoo",
              targetKey: "ヤフー商品説明",
            },
          ];
          for (const target of descriptionModelTargets) {
            const descriptionText = stripHtmlTags(target.keys.map((k) => domValues[k] || "").join("\n"));
            if (!descriptionText) continue;
            const missingNames = findMissingVehicleNames(modelValue, descriptionText, vehicleNameTokens);
            if (!missingNames.length) continue;
            addFinding(
              target.findingKey,
              `${target.label}に管理表の車種名「${modelValue}」の${missingNames.map((n) => `「${n}」`).join("、")}が見当たりません。コピー元の車種の説明文のままになっていないか確認してください`,
              "yellow",
              { targetKey: target.targetKey },
              "説明文の車種名"
            );
          }
        }
      }

      // 1d. 楽天商品名とYahoo商品名の差異チェック（ソフトチェック）: 同じ商品でもモール別に
      // 個別編集されるため、コピペミス・入力ミスによる意図しない差異が無いか確認する
      // （例:「4200lm 6000K」の一方が誤って「4200K」になっている等）。Yahoo!は入力できる
      // 文字数が少なく、その分の語を検索ワード欄等に移すことがあるため、findMissingWordsと
      // 同じ理屈（型式等・半角英数字を含む語は相手側の説明文にもあれば許容）で比較する。
      // <BR>等が単語にくっつくと分割がずれるため、比較前にHTMLタグを取り除く。
      {
        const rakutenTitle = stripHtmlTags(domValues["楽天商品名"] || "");
        const yahooTitle = stripHtmlTags(domValues["Yahoo商品名"] || "");
        if (rakutenTitle && yahooTitle) {
          const rakutenFreeText = ((freeTextKeys && freeTextKeys.rakuten) || [])
            .map((k) => domValues[k] || "")
            .join(" ");
          const yahooFreeText = ((freeTextKeys && freeTextKeys.yahoo) || [])
            .map((k) => domValues[k] || "")
            .join(" ");
          // 色・左右・前後の食い違いは0.で指摘済みのため、ここでは同じ語を重ねて指摘しない
          const onlyInRakuten = withoutReportedAttributeWords(
            findMissingWords(rakutenTitle, yahooTitle, yahooFreeText, true),
            reportedNameAttributes.rakuten
          );
          const onlyInYahoo = withoutReportedAttributeWords(
            findMissingWords(yahooTitle, rakutenTitle, rakutenFreeText, true),
            reportedNameAttributes.yahoo
          );
          if (onlyInRakuten.length || onlyInYahoo.length) {
            addFinding(
              "rakuten_yahoo_name_diff",
              `楽天の商品名とYahoo!の商品名に違いがあるようです。楽天にしかない語:「${onlyInRakuten.join("、") || "(なし)"}」／Yahoo!にしかない語:「${onlyInYahoo.join("、") || "(なし)"}」。入力ミス・コピペミスがないか確認してください（文字数の都合で検索ワード欄等に移した場合は問題ありません）`,
              "yellow",
              {},
              "楽天商品名"
            );
          }
        }
      }

      // 2. 残存チェック（コピー元照合）
      // 管理表の「コピー元」列にはコピー元商品の自社品番が入っている。それだけでなく、
      // コピー元商品自体の管理表行を引いて「品番」も突き合わせる（自社品番の文字列だけでなく
      // 「R147RO」のように品番だけが単独で残っているケースもあるため）。
      // 管理表は毎月更新されるため、コピー元が数年前に作られた商品だと最新の管理表には
      // 存在しないことが多い（copySourceMatchがnullになる）。その場合でも、自社品番は
      // 基本的に「メーカー名-品番」の形式（1.通販する蔵の商品マスター作成マニュアル [2]）
      // で作られているため、ハイフン以降の部分を品番の推定値として使う。
      // 自社の品番・自社品番（このページ自身のもの）。「製品ラインナップ」のような、
      // 同シリーズの兄弟品番を並べて案内するセクションでは、コピー元の品番と一緒に
      // 自社（今回作成中）の品番も同じ説明文中に載っているのが正しい状態のため、
      // 両方揃って見つかった場合は本当の更新し忘れではなく意図的な案内とみなしてスルーする
      // （ページ作成担当者からのフィードバックより）。
      const ownPartNoHeader = managementMatch.columnMap["品番"];
      const ownPartNo = ownPartNoHeader ? managementMatch.row[ownPartNoHeader] : null;
      const ownCompanyCode = domValues["自社品番"];

      const copyResidueFlaggedKeys = new Set();
      const copySourceHeader = managementMatch.columnMap["コピー元"];
      const copySource = copySourceHeader ? managementMatch.row[copySourceHeader] : null;
      if (copySource) {
        const needles = [{ label: "自社品番", value: copySource }];
        let mgmtPartNo = null;
        if (copySourceMatch) {
          const partNoHeader = copySourceMatch.columnMap["品番"];
          mgmtPartNo = partNoHeader ? copySourceMatch.row[partNoHeader] : null;
        }
        if (mgmtPartNo && !valuesEqual(mgmtPartNo, copySource)) {
          // 「FINESNOW」のようにシリーズ名をそのまま書いた品番は、残りの目印にしない（isDistinctivePartNo）
          if (isDistinctivePartNo(mgmtPartNo)) needles.push({ label: "品番", value: mgmtPartNo });
        } else {
          // 管理表にコピー元が見つからない場合の推定: 自社品番の最初のハイフン以降を
          // 品番候補とする（例: "bride-r147ro" → "R147RO"）。数字を含み4文字以上のときのみ
          // 採用し、短すぎる/一般的すぎる文字列による誤検出を避ける。
          const hyphenIdx = String(copySource).indexOf("-");
          if (hyphenIdx > 0) {
            const guessedPartNo = String(copySource).slice(hyphenIdx + 1);
            if (guessedPartNo.length >= 4 && /\d/.test(guessedPartNo)) {
              needles.push({ label: "品番（推定）", value: guessedPartNo.toUpperCase() });
            }
          }
        }
        for (const key of copySourceLogicalKeys || []) {
          const text = normalizeText(domValues[key] || "").toLowerCase();
          if (!text) continue;
          const ownCodeFound =
            (ownCompanyCode && text.includes(normalizeText(ownCompanyCode).toLowerCase())) ||
            (ownPartNo && text.includes(normalizeText(ownPartNo).toLowerCase()));
          if (ownCodeFound) continue; // 自社の品番も一緒に載っている＝製品ラインナップ等の意図的な案内
          for (const needle of needles) {
            const n = normalizeText(needle.value).toLowerCase();
            if (n && text.includes(n)) {
              addFinding(
                `copy_residue_${key}`,
                `「${key}」内にコピー元の${needle.label}「${needle.value}」がそのまま残っています`,
                "yellow",
                {},
                key
              );
              copyResidueFlaggedKeys.add(key);
              break; // 同じ項目で複数のneedleが一致しても1件にまとめる
            }
          }
        }
      }

      // 2b. 同じメーカー（自社品番の接頭辞が同じ）の他商品の品番残存チェック
      // 管理表の「コピー元」列は実際にする蔵でコピーした商品と食い違っていることがある
      // （似た別商品からコピーしたのに、コピー元列が更新されていないケース）。
      // その場合でも、同じメーカーの他商品の品番が誤って残っていればここで見つけられる。
      // 上のコピー元照合で既に見つかっている項目は二重に報告しない。
      if (siblingPartNumbers && siblingPartNumbers.length) {
        // この商品の車種名（車種別タグ表に載っている名前）。下の「意図的な案内リンク」の判定で、リンク先が
        // 別の車種の商品かどうかを調べるのに使う。車種別タグ表が未読み込みなら空（従来どおり判定する）。
        const ownModelHeader = managementMatch.columnMap["車種名"];
        const ownVehicles =
          vehicleNameTokens && vehicleNameTokens.length && ownModelHeader
            ? collectVehicleNames(managementMatch.row[ownModelHeader], vehicleNameTokens)
            : new Map();
        for (const key of copySourceLogicalKeys || []) {
          if (copyResidueFlaggedKeys.has(key)) continue;
          const text = normalizeText(domValues[key] || "").toLowerCase();
          if (!text) continue;
          for (const sibling of siblingPartNumbers) {
            if (!sibling.partNo || String(sibling.partNo).length < 4) continue;
            // 「FINESNOW」のようにシリーズ名をそのまま書いた品番は、目印にしない（同じシリーズなら画像のファイル名などに普通に出てくる）
            if (!isDistinctivePartNo(sibling.partNo)) continue;
            if (ownPartNo && valuesEqual(sibling.partNo, ownPartNo)) continue;
            // セット商品は自社の「品番」自体が構成単品の品番を「+」で連結した値になっている
            // （例: 自社品番="sankei-se-1751rl-set"の品番="SE-1751L+SE-1751R"）。この場合、
            // 構成単品側の品番（例:"SE-1751L"）が商品名・説明文に含まれるのは正しいセット内容の
            // 表記であり、コピー元取り違えの残存ではないためスルーする。
            if (ownPartNo && normalizeText(ownPartNo).toLowerCase().includes(normalizeText(sibling.partNo).toLowerCase())) continue;
            const n = normalizeText(sibling.partNo).toLowerCase();
            if (!n || !text.includes(n)) continue;
            // 兄弟商品自身の自社品番（例: 右用/左用リンクのhref中の"bride-t386mo"）が
            // 本文に含まれる場合は、ラインナップ間の意図的な案内リンク（右用/左用・年式違い等）
            // とみなしスルーする。コピー元取り違えの残存であれば、通常リンク先の自社品番までは
            // 一致しないため、この条件で誤検知を避けられる。
            // ただし、コピー元の商品の「同一適合LINEUP」のリンクがそのまま残っている場合は、リンク先の自社品番も
            // 本文に載っているため、この例外で素通りしてしまう（今のスマホ版のリンクがコピー元のままなのに検知
            // されない、との指摘）。リンク先が「別の車種」の商品なら、同じ車種の別グレード・右用/左用ではないので
            // 例外にせず指摘する。車種を比べられる（両方の車種名が車種別タグ表に載っている）ときだけ判定する。
            const siblingCode = normalizeText(sibling.code || "").toLowerCase();
            if (siblingCode && text.includes(siblingCode)) {
              const siblingVehicles = ownVehicles.size ? collectVehicleNames(sibling.model, vehicleNameTokens) : new Map();
              const otherVehicle =
                siblingVehicles.size > 0 && !Array.from(siblingVehicles.keys()).some((token) => ownVehicles.has(token));
              if (!otherVehicle) continue;
              addFinding(
                `sibling_link_other_vehicle_${key}`,
                `「${key}」内に、別の車種の商品「${sibling.code}」（${Array.from(siblingVehicles.values()).join("・")}）へのリンク・品番が含まれています。この商品の車種は「${Array.from(ownVehicles.values()).join("・")}」です。コピー元の「同一適合LINEUP」などのリンクが残っていないか確認してください`,
                "yellow",
                {},
                key
              );
              break;
            }
            addFinding(
              `sibling_residue_${key}`,
              `「${key}」内に別商品「${sibling.code}」の品番「${sibling.partNo}」らしき文字列が含まれています。コピー元が実際には別の商品だった可能性があります`,
              "yellow",
              {},
              key
            );
            break;
          }
        }
      }

      // 2b-2. 商品説明文の自社品番整合性チェック（PC版⇔スマホ版）
      // テンプレートによっては商品説明文の冒頭に「・〇〇工業 △△、{品番}です。」のように
      // 自社の品番を書き込む運用があり、コピー元のままこの挿入箇所だけ片方のモール（PC版/
      // スマホ版）で空欄のまま残ってしまうミスがある。2d.のPC/スマホ比較は適合車両情報・
      // 注意書きに範囲を絞っているため本文（宣伝文等）までは見ておらず、このミスは拾えない。
      // 宣伝文の言い回し自体の違いまで指摘するとノイズになる（ルールブックNo.48の方針）ため、
      // 品番の文字列が本文中に「あるかないか」だけをPC版⇔スマホ版で突き合わせる。
      if (ownPartNo && String(ownPartNo).trim()) {
        const ownPartNoNorm = normalizeText(ownPartNo).toLowerCase();
        const descriptionPairs = [
          {
            pcText: [domValues["楽天PC用商品説明文"], domValues["楽天PC用販売説明文"]].filter(Boolean).join("\n"),
            mobileText: [domValues["楽天モバイル用商品説明文"], domValues["楽天スマホ用商品説明文"]].filter(Boolean).join("\n"),
            label: "楽天",
          },
          {
            pcText: domValues["ヤフー商品説明"] || "",
            mobileText: domValues["Yahooスマートフォン用フリースペース"] || "",
            label: "Yahoo!",
          },
        ];
        for (const pair of descriptionPairs) {
          if (!pair.pcText && !pair.mobileText) continue;
          const pcHas = normalizeText(stripHtmlTags(pair.pcText)).toLowerCase().includes(ownPartNoNorm);
          const mobileHas = normalizeText(stripHtmlTags(pair.mobileText)).toLowerCase().includes(ownPartNoNorm);
          if (pcHas !== mobileHas) {
            addFinding(
              `own_partno_description_mismatch_${pair.label}`,
              `${pair.label}の商品説明文に、自社の品番「${ownPartNo}」が${pcHas ? "PC版にはあるのにスマホ版に無い" : "スマホ版にはあるのにPC版に無い"}ようです。コピー元の品番挿入欄が空欄のまま残っていないか確認してください`,
              "yellow",
              {},
              "商品説明文自社品番不一致"
            );
          }
        }
      }
    }

    // 2b-3. 説明文の1行目（最初の「・」の文。「・三恵工業 ラックエンド SR-7820 2個セットです。」）の確認。
    // 外注が作ったページで、品番の前の半角スペース抜け・品番の文字の重複・「です。」が次の行に入っている、等が見つからなかった。
    //  ・品番の前後の区切り: 検索にかかるよう、品番は前後を半角スペースで区切る（読点の後・「です」の前はそのままでよい）
    //  ・品番の文字違い: 品番が別の語の一部になっている（BAC-HN21RR）
    //  ・文の途中の改行: 最初の「。」より前で改行されている
    //  ・PC版とスマホ版の差異: 上の3つで指摘していないとき、1行目をそのまま（空白・改行も含めて）比べて、違えば指摘する
    // 管理表が無くても、PC版とスマホ版の比較はできる（品番の確認は管理表の品番がある商品だけ）。
    {
      const partNoHeader = managementMatch && managementMatch.columnMap ? managementMatch.columnMap["品番"] : null;
      const lineTokens = firstLinePartNumbers(partNoHeader ? managementMatch.row[partNoHeader] : null);
      const mallFields = [
        { label: "楽天", pcKey: "楽天PC用商品説明文", spKey: "楽天スマホ用商品説明文" },
        { label: "Yahoo!", pcKey: "ヤフー商品説明", spKey: "Yahooスマートフォン用フリースペース" },
      ];
      for (const mall of mallFields) {
        const lines = {};
        let reported = false;
        for (const [version, key] of [["PC版", mall.pcKey], ["スマホ版", mall.spKey]]) {
          const line = extractFirstBullet(domValues[key]);
          lines[version] = line;
          if (line === null) continue;
          const partNoResult = lineTokens.length ? checkFirstBulletPartNumber(line, lineTokens) : null;
          if (partNoResult && partNoResult.type === "spacing") {
            addFinding(
              `description_firstline_spacing_${key}`,
              `「${key}」の1行目で、品番「${partNoResult.token}」の${partNoResult.side}が${partNoResult.full ? "全角スペースになっています" : "半角スペースで区切られていません"}（「${partNoResult.context}」）。検索にかかるよう、品番と前後の言葉は半角スペースで区切ってください`,
              "yellow",
              { targetKey: key },
              "説明文1行目の書き方"
            );
            reported = true;
          } else if (partNoResult && partNoResult.type === "mismatch") {
            addFinding(
              `description_firstline_partno_${key}`,
              `「${key}」の1行目の品番が、管理表の品番「${partNoResult.token}」と一致しません（「${partNoResult.word}」）。文字の重複・欠け、スペース抜けがないか確認してください`,
              "yellow",
              { targetKey: key },
              "説明文1行目の書き方"
            );
            reported = true;
          }
          if (firstBulletBroken(line)) {
            addFinding(
              `description_firstline_broken_${key}`,
              `「${key}」の1行目の文が、途中で改行されています（「${showFirstBullet(line)}」）。1行に続けてください`,
              "yellow",
              { targetKey: key },
              "説明文1行目の書き方"
            );
            reported = true;
          }
        }
        // 上で指摘したときは、同じ原因の差異を重ねて指摘しない（直して確認し直せば、残った差異が出る）
        if (!reported && lines["PC版"] !== null && lines["スマホ版"] !== null && lines["PC版"] !== lines["スマホ版"]) {
          addFinding(
            `description_firstline_diff_${mall.label}`,
            `${mall.label}のPC版とスマホ版の説明文の1行目（「・」で始まる最初の文）に違いがあります。PC版:「${showFirstBullet(lines["PC版"], lines["スマホ版"])}」／スマホ版:「${showFirstBullet(lines["スマホ版"], lines["PC版"])}」。入力ミス・コピペミスがないか確認してください`,
            "yellow",
            { targetKey: mall.spKey },
            "説明文1行目のPC・スマホの違い"
          );
        }
      }
    }

    // 2c. 商品タイプ整合性チェック（サイトカテゴリの選択ミス検知）: 商品名に含まれる
    // 「フルバケット」等の商品タイプキーワードと矛盾する別キーワード（「リクライニング」等）が
    // サイトカテゴリ側に残っていないか調べる。コピー元テンプレートのカテゴリを消し忘れた
    // ケースで検知できる。楽天・Yahoo!のサイトカテゴリはそれぞれ別に選択されるため、
    // モールごとに個別にチェックする（managementMatchが無くても実行できる）。
    {
      const categoryCheckTargets = [
        {
          nameKeys: ["楽天商品名", "商品名"],
          categoryKeys: ["楽天サイトカテゴリ1", "楽天サイトカテゴリ2", "楽天サイトカテゴリ3", "楽天サイトカテゴリ4", "楽天サイトカテゴリ5"],
          label: "楽天のサイトカテゴリ",
          severityKey: "楽天サイトカテゴリ整合性",
        },
        {
          nameKeys: ["Yahoo商品名", "商品名"],
          categoryKeys: ["Yahooサイトカテゴリ1", "Yahooサイトカテゴリ2", "Yahooサイトカテゴリ3", "Yahooサイトカテゴリ4", "Yahooサイトカテゴリ5"],
          label: "Yahoo!のサイトカテゴリ",
          severityKey: "Yahooサイトカテゴリ整合性",
        },
      ];
      // 下の2c-2.でシート形状の食い違いを同じモールについて二重に指摘しないよう、ここで指摘したモールを覚えておく
      const keywordConflictLabels = new Set();
      for (const target of categoryCheckTargets) {
        const rawName = target.nameKeys.map((k) => domValues[k] || "").find((v) => v);
        const nameText = normalizeText(rawName || "").toLowerCase();
        if (!nameText) continue;
        const categoryText = normalizeText(target.categoryKeys.map((k) => domValues[k] || "").join(" ")).toLowerCase();
        if (!categoryText) continue;
        const conflict = findProductTypeKeywordConflict(nameText, categoryText);
        if (conflict) {
          addFinding(
            `category_type_mismatch_${target.categoryKeys[0]}`,
            `商品名は「${conflict.nameKeyword}」なのに、${target.label}に「${conflict.categoryKeyword}」が設定されています。コピー元のカテゴリのまま変更し忘れていないか確認してください`,
            "yellow",
            {},
            target.severityKey
          );
          keywordConflictLabels.add(target.label);
        }
      }

      // 2c-2. 商品のタイプとサイトカテゴリのタイプの食い違いチェック: サイトカテゴリの階層に
      // 「BGタイプ」「タイプRS」のようなタイプの表記があるとき、商品のタイプと食い違っていないか調べる
      // （BTタイプの商品なのに、コピー元のBGタイプのカテゴリのままになっている等。ページ作成担当者からの
      // フィードバックより）。正しいカテゴリまでは判断せず、食い違っているときだけ知らせる。
      // 商品のタイプは根拠の強い順に、BRIDEのシートレールならメーカー品番の末尾（N112BT→BT）、
      // 管理表のシリーズ（「シートレール BTタイプ」）、商品名等にある「〇〇タイプ」の表記から読み取る
      // （管理表は登録時点で分かっている情報のため、メーカー品番を優先する）。
      // タイプ表記の直前の語（「シートレール」等）がカテゴリの階層にも含まれる場合だけ比べ、車種名の
      // 「タイプR」のような無関係な表記とは比べない。商品のタイプが分からない、またはカテゴリに
      // タイプの表記が無い場合は、判断材料が無いので何もしない。
      // BRIDEのシートレールはタイプからシート形状（フルバケット/リクライニング）も分かるため、
      // 「…≫シートレール≫リクライニング」のようなタイプ表記の無いカテゴリとも比べる。
      {
        const NAME_FIELD_LABELS = {
          楽天商品名: "楽天の商品名",
          Yahoo商品名: "Yahoo!の商品名",
          商品名: "商品名",
          商品名略称: "商品名略称",
          メーカー品名: "メーカー品名",
        };
        const seriesHeader = managementMatch && managementMatch.columnMap["シリーズ"];
        const seriesValue = seriesHeader ? String(managementMatch.row[seriesHeader] || "").trim() : "";
        const identityText = normalizeText(
          [...Object.keys(NAME_FIELD_LABELS).map((k) => domValues[k] || ""), seriesValue].join(" ")
        ).toUpperCase();
        const isBrideRail =
          (/^bride-/i.test(String(domValues["自社品番"] || "").trim()) || /BRIDE|ブリッド/.test(identityText)) &&
          identityText.includes("シートレール");

        const makerCode = String(domValues["メーカー品番"] || "").trim();
        const makerCodes = isBrideRail
          ? [
              ...new Set(
                normalizeText(makerCode)
                  .toUpperCase()
                  .split("+")
                  .map((part) => {
                    const m = part.trim().match(/^[A-Z]{1,2}\d{2,4}([A-Z]{2})$/);
                    return m && brideRailSeatKind(m[1]) ? m[1] : null;
                  })
                  .filter(Boolean)
              ),
            ]
          : [];
        // Yahoo!等でカテゴリの階層名が「シートレール」でない場合（「フルバケット用レール」等）も比べられるよう、
        // 「レール」やブランド名の階層とも関係ありとみなす
        const makerSource = {
          entries: makerCodes.map((code) => ({ code, expr: `${code}タイプ`, words: ["シートレール", "レール", "BRIDE", "ブリッド"] })),
          describe: () => `メーカー品番「${makerCode}」は${makerCodes.map((c) => `${c}タイプ`).join("・")}です`,
        };
        const seriesSource = {
          entries: extractTypeExpressions(seriesValue),
          describe: () => `管理表のシリーズは「${seriesValue}」です`,
        };
        const nameSourceFor = (nameKeys) => {
          const entries = [];
          nameKeys.forEach((key) => {
            extractTypeExpressions(domValues[key] || "").forEach((e) => entries.push(Object.assign({ field: NAME_FIELD_LABELS[key] }, e)));
          });
          return {
            entries,
            describe: (related) =>
              `${related[0].field}に${[...new Set(related.map((e) => `「${e.expr}」`))].join("")}とあります`,
          };
        };

        // BRIDEのシートレールのシート形状（根拠の強い順に、最初に分かったもの）
        let seat = null;
        if (isBrideRail) {
          for (const source of [makerSource, seriesSource, nameSourceFor(Object.keys(NAME_FIELD_LABELS))]) {
            const railEntries = source.entries.filter((e) => brideRailSeatKind(e.code));
            const kinds = [...new Set(railEntries.map((e) => brideRailSeatKind(e.code)))];
            if (kinds.length === 1) {
              const codes = [...new Set(railEntries.map((e) => `${e.code}タイプ`))].join("・");
              seat = {
                kind: kinds[0],
                describe: () => `${source.describe(railEntries)}。${codes}は${BRIDE_SEAT_LABELS[kinds[0]]}です`,
              };
              break;
            }
            if (kinds.length > 1) break; // 形状の違うタイプが混ざっていて1つに決められない場合は比べない
          }
        }

        for (const target of categoryCheckTargets) {
          const sources = [makerSource, seriesSource, nameSourceFor(target.nameKeys.concat(["商品名略称", "メーカー品名"]))];
          target.categoryKeys.forEach((categoryKey, idx) => {
            const path = String(domValues[categoryKey] || "").trim();
            if (!path) return;
            const { types, others, otherTexts } = splitCategoryPath(path);
            const slotLabel = `${target.label}${idx + 1}`;
            const pathForDisplay = truncateForDisplay(path.replace(/\s+/g, " "), 100);

            let typeMismatch = false;
            if (types.length) {
              for (const source of sources) {
                const related = source.entries.filter((e) => isTypeRelatedToCategory(e, others));
                if (!related.length) continue;
                const productCodes = new Set(related.map((e) => e.code));
                if (!types.some((t) => productCodes.has(t.code))) {
                  typeMismatch = true;
                  addFinding(
                    `category_type_code_mismatch_${categoryKey}`,
                    `${slotLabel}が「${types.map((t) => t.expr).join("・")}」になっていますが、${source.describe(related)}（カテゴリ: ${pathForDisplay}）。コピー元のカテゴリのまま変更し忘れていないか確認してください`,
                    "yellow",
                    { targetKey: categoryKey },
                    target.severityKey
                  );
                }
                break; // 一番根拠の強い情報だけで判断する
              }
            }

            if (typeMismatch || !seat || keywordConflictLabels.has(target.label)) return;
            if (!others.some((s) => s.includes("シートレール"))) return;
            const ownKeywords = BRIDE_SEAT_KEYWORDS[seat.kind];
            const otherKeywords = Object.keys(BRIDE_SEAT_KEYWORDS)
              .filter((kind) => kind !== seat.kind)
              .flatMap((kind) => BRIDE_SEAT_KEYWORDS[kind]);
            if (otherTexts.some((s) => ownKeywords.some((k) => s.includes(k)))) return;
            const conflictSegment = otherTexts.find((s) => otherKeywords.some((k) => s.includes(k)));
            if (!conflictSegment) return;
            addFinding(
              `category_seat_kind_mismatch_${categoryKey}`,
              `${slotLabel}が「${conflictSegment}」になっていますが、${seat.describe()}（カテゴリ: ${pathForDisplay}）。コピー元のカテゴリのまま変更し忘れていないか確認してください`,
              "yellow",
              { targetKey: categoryKey },
              target.severityKey
            );
          });
        }
      }
    }

    // 2d. PC版／スマホ版の内容不一致チェック: 説明文全体を比較すると、書き方の違う長い
    // 宣伝文・スペック表がノイズとして引っかかり判断が難しくなるため、実際に更新し忘れやすい
    // 「適合車両情報（品番・型式・年式）」欄と「※〜」の注意書きだけに絞って比較する。
    // PC版はテーブル、スマホ版は■《》：などの記号付き箇条書きで同じ内容を書く運用のため、
    // 記号や語順の違いは無視し、単語単位の集合として比較する。片方に絞り込み対象が
    // 一つも見つからない場合は比較材料が無いので何もしない（managementMatchが無くても
    // 実行できる）。
    {
      // スマホ版は箇条書きの見出しとして「■注記」を書くが、PC版（テーブル形式）では
      // この見出し語自体を書かない運用（見出しの後ろの実際の注記内容は※行として別途
      // extractCautionLinesで拾う）。そのため「注記」という見出し語だけが毎回PC/スマホの
      // 差分として検出されてしまっていた。過去に作成したページも同じ運用のため、この
      // 単語だけは比較対象から除外する（ページ作成担当者からのフィードバックより）。
      // 「適合車両情報」等の見出し語も同様。比較範囲は最初の見出しの後ろからなので、片方にだけ
      // 見出しが2回ある（「■適合情報」の下に「■適合車両情報」がある、ページ内リンクの後に本来の
      // 見出しがある等）と、2回目の見出し語だけが片方にしかない語として検出されてしまっていた
      // （「スマホ版にしかない語:「適合車両情報」」の誤検知。ページ作成担当者からのフィードバックより）。
      // 見出し語は車種名・型式・年式のようなデータではないため、比較対象から除外して問題ない。
      const PC_MOBILE_DIFF_IGNORE_WORDS = new Set(["注記"].concat(FITMENT_HEADING_WORDS).map(normalizeForCompare));
      const pcMobileTargets = [
        {
          // 楽天は「PC用商品説明文」とは別枠の「PC用販売説明文」に「※画像はイメージです。」
          // 等の注意書きが書かれていることがあり、そちらにしか無い内容を見落として
          // スマホ側にしかない差分として誤検知していたため、両方合わせてPC側とみなす
          // （PC用販売説明文にはスマホ側の対応項目が無い）。
          pcKeys: ["楽天PC用商品説明文", "楽天PC用販売説明文"],
          mobileKey: "楽天スマホ用商品説明文",
          label: "楽天のPC用商品説明文とスマホ用商品説明文",
        },
        {
          pcKeys: ["ヤフー商品説明"],
          mobileKey: "Yahooスマートフォン用フリースペース",
          label: "Yahoo!の商品説明とスマートフォン用フリースペース",
        },
      ];
      for (const target of pcMobileTargets) {
        // pcKeys[0]＝本来のPC用商品説明文のみの内容（「PCにあってスマホに無い」の判定に使う）。
        // 「PC用販売説明文」のような補助欄は、スマホ側の内容がPC側のどちらかにあれば良い
        // （＝「スマホにあってPCに無い」の見落とし防止）という片方向の救済にのみ使い、
        // 補助欄だけにある内容をもって「PCにあってスマホに無い」とは指摘しない
        // （補助欄はスマホ側に対応欄が無く、元々スマホには載らない運用のため。
        // 作業者からのフィードバックより）。
        const relevantTextOf = (key, mergeBreaks) => extractRelevantMismatchText(domValues[key], mergeBreaks);
        if (!target.pcKeys.some((k) => relevantTextOf(k, true)) && !relevantTextOf(target.mobileKey, true)) continue;
        // 見出しラベル内の<br>の扱い（連結する／区切る）はテンプレートごとに違い、PC側とスマホ側で
        // 書き方が噛み合わないとラベルだけが差分に出る（例: PC「バネレート<br>フロント/リア」とスマホ
        // 「バネレート フロント/リア」）。両側とも2通りで取り出して、食い違いが最も少ない組み合わせを
        // 使う。実際の違い（型式・年式の打ち間違い等）はどの組み合わせでも残るので、見逃しにはならない。
        // 同数のときは従来どおり（両側とも連結あり）を使う。
        const tokenMapsOf = (mergeBreaks) => ({
          pcMain: buildTextTokenMap(stripHtmlTags(relevantTextOf(target.pcKeys[0], mergeBreaks))),
          pcCombined: buildTextTokenMap(
            stripHtmlTags(target.pcKeys.map((k) => relevantTextOf(k, mergeBreaks)).filter(Boolean).join("\n"))
          ),
          mobile: buildTextTokenMap(stripHtmlTags(relevantTextOf(target.mobileKey, mergeBreaks))),
        });
        const merged = tokenMapsOf(true);
        const split = tokenMapsOf(false);
        const diffOf = (pc, mobile) => ({
          onlyPc: Array.from(pc.pcMain.keys())
            .filter((k) => !mobile.mobile.has(k) && !PC_MOBILE_DIFF_IGNORE_WORDS.has(k))
            .map((k) => pc.pcMain.get(k)),
          onlyMobile: Array.from(mobile.mobile.keys())
            .filter((k) => !pc.pcCombined.has(k) && !PC_MOBILE_DIFF_IGNORE_WORDS.has(k))
            .map((k) => mobile.mobile.get(k)),
        });
        const { onlyPc, onlyMobile } = [diffOf(merged, merged), diffOf(split, merged), diffOf(merged, split), diffOf(split, split)].reduce(
          (best, d) => (d.onlyPc.length + d.onlyMobile.length < best.onlyPc.length + best.onlyMobile.length ? d : best)
        );
        if (onlyPc.length || onlyMobile.length) {
          addFinding(
            `pc_mobile_mismatch_${target.pcKeys[0]}`,
            `${target.label}の適合車両情報・注意書きに違いがあるようです。PC版にしかない語:「${truncateForDisplay(onlyPc.join("、") || "(なし)", 80)}」／スマホ版にしかない語:「${truncateForDisplay(onlyMobile.join("、") || "(なし)", 80)}」`,
            "yellow",
            {},
            target.pcKeys[0]
          );
        }
      }
    }

    // 2e. 商品名のスペース表記チェック（ページ作成担当者からのフィードバックより）:
    // 半角スペースが2つ以上連続しているもの、末尾に半角/全角スペースが余分に残っているものは
    // 見た目上不自然なためイエロー扱いとする（managementMatchが無くても実行できる）。
    // 重大度は楽天商品名・Yahoo商品名の設定（コピー元残存・車種名整合性等と共通）ではなく、
    // このスペースチェック専用の設定（初期値イエロー）で判定する（楽天商品名等の色を
    // 変えても、スペースの指摘はイエローのままにするため）。
    {
      const DOUBLE_HALFWIDTH_SPACE_RE = / {2,}/;
      const TRAILING_SPACE_RE = /[ 　]$/;
      const PRODUCT_NAME_SPACE_SEVERITY_KEY = "商品名のスペース";
      const productNameSpaceTargets = [
        { key: "楽天商品名", label: "楽天の商品名" },
        { key: "Yahoo商品名", label: "Yahoo!の商品名" },
      ];
      for (const target of productNameSpaceTargets) {
        const raw = domValues[target.key];
        if (!raw) continue;
        if (DOUBLE_HALFWIDTH_SPACE_RE.test(raw)) {
          addFinding(
            `product_name_double_space_${target.key}`,
            `${target.label}に半角スペースが2つ以上連続して入っています`,
            "yellow",
            { targetKey: target.key },
            PRODUCT_NAME_SPACE_SEVERITY_KEY
          );
        }
        if (TRAILING_SPACE_RE.test(raw)) {
          addFinding(
            `product_name_trailing_space_${target.key}`,
            `${target.label}の末尾に不要なスペースが入っています`,
            "yellow",
            { targetKey: target.key },
            PRODUCT_NAME_SPACE_SEVERITY_KEY
          );
        }
      }

      // 2e-2. コード系入力欄の空白混入チェック（ページ作成担当者からのフィードバックより）:
      // 自社品番・各モールの商品番号・カタログID・JANコード・SKUコード等は本来スペースを
      // 含まない識別子のため、先頭/末尾/途中を問わずスペース（半角・全角）が1文字でも
      // 入っていれば入力ミス（コピペ時の混入等）とみなす。商品名と違い語の区切りとして
      // スペースを使う場面が無いため、2個以上連続・末尾限定ではなく「1文字でもあれば」で判定する。
      // 重大度は各項目の設定（自社品番・メーカー品番はレッド等）ではなく、この空白チェック専用の
      // 設定（初期値イエロー）で判定する（依頼どおりイエローで注意する。以前は項目の設定を使って
      // いたため、自社品番・メーカー品番・SKU情報ではレッドになっていた）。
      const ANY_SPACE_RE = /[ 　]/;
      const CODE_SPACE_SEVERITY_KEY = "コード欄のスペース";
      const codeFieldTargets = [
        { key: "自社品番", label: "自社品番" },
        { key: "メーカー品番", label: "メーカー品番", spacesMayBeIntended: true },
        { key: "楽天商品管理番号", label: "楽天の商品管理番号" },
        { key: "楽天商品番号", label: "楽天の商品番号" },
        { key: "楽天カタログID", label: "楽天のカタログID" },
        { key: "ヤフー商品コード", label: "Yahoo!の商品コード" },
        { key: "ヤフーJANコード", label: "Yahoo!のJANコード" },
        { key: "Yahoo製品コード", label: "Yahoo!の製品コード", spacesMayBeIntended: true },
        { key: "Yahooショッピング製品コード", label: "Yahoo!ショッピング製品コード" },
      ];
      // メーカー品番（とそれをもとに入れる製品コード）には、入力ミスではないスペースもある。
      // ・セット商品の「SR-7820 2set」のような、品番と数量の間のスペース（セット構成のチェックで使う書き方）
      // ・管理表の品番にもともとスペースがあり、そのとおりに入力されているもの（「Citrus Foam」等）
      const withoutSetQuantitySpaces = (raw) =>
        String(raw)
          .normalize("NFKC")
          .split("+")
          .map((token) => token.replace(/\s+\d+\s*(?:個|本|枚|組)?\s*(?:set|セット)\s*$/i, (suffix) => suffix.replace(/\s+/g, "")))
          .join("+");
      const sameAsManagementValue = (domKey, raw) =>
        !!managementMatch &&
        (equalityPairs || []).some((pair) => {
          if (pair.domKey !== domKey) return false;
          const header = managementMatch.columnMap[pair.mgmtKey];
          const expected = header ? managementMatch.row[header] : undefined;
          return expected !== undefined && expected !== null && String(expected) === raw;
        });
      for (const target of codeFieldTargets) {
        const raw = domValues[target.key];
        if (!raw || !ANY_SPACE_RE.test(raw)) continue;
        if (target.spacesMayBeIntended && (!ANY_SPACE_RE.test(withoutSetQuantitySpaces(raw)) || sameAsManagementValue(target.key, raw))) {
          continue;
        }
        addFinding(
          `code_field_space_${target.key}`,
          `${target.label}「${raw}」にスペースが含まれています。入力ミスの可能性があるため確認してください`,
          "yellow",
          { targetKey: target.key },
          CODE_SPACE_SEVERITY_KEY
        );
      }

      const skuRowsForSpaceCheck = domValues.__skuRows || [];
      skuRowsForSpaceCheck.forEach((sku, idx) => {
        const skuFieldTargets = [
          { value: sku.skuCode, label: "SKUコード" },
          { value: sku.janCode, label: "正規JAN" },
          { value: sku.shelfNumber, label: "棚番号" },
          { value: sku.asin, label: "ASIN" },
        ];
        for (const f of skuFieldTargets) {
          if (f.value && ANY_SPACE_RE.test(f.value)) {
            addFinding(
              `sku_code_space_${f.label}_${idx}`,
              `SKU情報 ${idx + 1}行目の${f.label}「${f.value}」にスペースが含まれています。入力ミスの可能性があるため確認してください`,
              "yellow",
              { targetKey: "SKU情報" },
              CODE_SPACE_SEVERITY_KEY
            );
          }
        }
      });
    }

    // 2e-3. 環境依存文字チェック（出品前のチェックで「フォレスタ―」の「―」が環境依存文字として
    // 指摘されたため）: 商品名・キャッチコピー・説明文に環境依存文字があれば、項目ごとに、どの文字が
    // どこにあるかを示してイエローで知らせる（判定の範囲はisEnvironmentDependentCharを参照）。
    // 重大度は各項目の設定ではなく、このチェック専用の設定（初期値イエロー）で判定する。説明文は
    // テンプレートの「容量：300ℓ」のように同じ文字が何か所にも出ることがあるため、商品名とは別の設定にする。
    {
      const NAME_SEVERITY_KEY = "環境依存文字（商品名）";
      const TEXT_SEVERITY_KEY = "環境依存文字（説明文）";
      const ENV_CHAR_TARGETS = [
        { key: "商品名", label: "商品名", severityKey: NAME_SEVERITY_KEY },
        { key: "商品名略称", label: "商品名略称", severityKey: NAME_SEVERITY_KEY },
        { key: "メーカー品名", label: "メーカー品名", severityKey: NAME_SEVERITY_KEY },
        { key: "楽天商品名", label: "楽天の商品名", severityKey: NAME_SEVERITY_KEY },
        { key: "Yahoo商品名", label: "Yahoo!の商品名", severityKey: NAME_SEVERITY_KEY },
        { key: "ヤフーキャッチコピー", label: "Yahoo!のキャッチコピー", severityKey: TEXT_SEVERITY_KEY },
        { key: "楽天PC用商品説明文", label: "楽天のPC用商品説明文", severityKey: TEXT_SEVERITY_KEY },
        { key: "楽天PC用販売説明文", label: "楽天のPC用販売説明文", severityKey: TEXT_SEVERITY_KEY },
        { key: "楽天モバイル用商品説明文", label: "楽天のモバイル用商品説明文", severityKey: TEXT_SEVERITY_KEY },
        { key: "楽天スマホ用商品説明文", label: "楽天のスマホ用商品説明文", severityKey: TEXT_SEVERITY_KEY },
        { key: "ヤフー商品説明", label: "Yahoo!の商品説明", severityKey: TEXT_SEVERITY_KEY },
        { key: "ヤフー商品情報", label: "Yahoo!の商品情報", severityKey: TEXT_SEVERITY_KEY },
        { key: "Yahooフリースペース1", label: "Yahoo!のフリースペース1", severityKey: TEXT_SEVERITY_KEY },
        { key: "Yahooフリースペース2", label: "Yahoo!のフリースペース2", severityKey: TEXT_SEVERITY_KEY },
        { key: "Yahooフリースペース3", label: "Yahoo!のフリースペース3", severityKey: TEXT_SEVERITY_KEY },
        { key: "Yahooスマートフォン用フリースペース", label: "Yahoo!のスマートフォン用フリースペース", severityKey: TEXT_SEVERITY_KEY },
      ];
      const MAX_LISTED = 5;
      for (const target of ENV_CHAR_TARGETS) {
        const text = stripHtmlTags(domValues[target.key] || "");
        if (!text) continue;
        const found = findEnvironmentDependentChars(text);
        if (!found.length) continue;
        const listed = found.slice(0, MAX_LISTED).map((f) => {
          const desc = ENV_CHAR_DESCRIPTIONS[f.ch];
          return `「${f.ch}」（${desc ? `${desc}。` : ""}「${f.context}」の部分）`;
        });
        const more = found.length > MAX_LISTED ? `ほか${found.length - MAX_LISTED}種類` : "";
        const longVowelHint = found.some((f) => f.afterKatakana && LONG_VOWEL_LOOKALIKES.has(f.ch))
          ? "カタカナの後の横線は、伸ばす音なら長音記号「ー」に直してください。"
          : "";
        addFinding(
          `env_dependent_char_${target.key}`,
          `${target.label}に環境依存文字があります：${listed.join("、")}${more}。${longVowelHint}モールで文字化けやエラーになることがあるため、別の文字に置き換えてください`,
          "yellow",
          { targetKey: target.key },
          target.severityKey
        );
      }
    }

    // 2e-4. HTMLの検査: 閉じタグの書き忘れ・入れ子の順序違い・その欄で使えないタグ等があると、
    // する蔵には登録できても、あとでモールへ反映するときにエラーになる。欄ごとにイエローで知らせる。
    checkHtmlProblems(domValues, addFinding);

    // 2f. 商品名の文字数（バイト数）チェック: する蔵側の制限文字数を超えていると、
    // レフェリー上は何も問題なく見えても実際にはする蔵側で登録エラーになってしまう
    // （ページ作成担当者からのフィードバックより。楽天255バイト・Yahoo!128バイトが上限）。
    {
      const productNameByteLimits = [
        { key: "楽天商品名", label: "楽天の商品名", maxBytes: 255 },
        { key: "Yahoo商品名", label: "Yahoo!の商品名", maxBytes: 128 },
      ];
      for (const target of productNameByteLimits) {
        const raw = domValues[target.key];
        if (!raw) continue;
        const byteLength = calcDisplayByteLength(raw);
        if (byteLength > target.maxBytes) {
          addFinding(
            `product_name_byte_overflow_${target.key}`,
            `${target.label}が制限文字数を超えています（最大: ${target.maxBytes}バイト、現在: ${byteLength}バイト）。この状態ではする蔵に登録できません`,
            "yellow",
            {},
            target.key
          );
        }
      }
    }

    // 2g. DIXCEL「同一適合ラインナップ」リンクの品番チェック
    // DIXCELの一部商品ページには、同一適合ラインナップ（型式違い等）の他商品ページへ案内する
    // 画像リンク（dixcel-rotor-lineup.jpg等）があり、リンク先の検索URLに
    // 「dixcel+{品番の数字部分}」という形でこのページ自身の品番を埋め込む運用になっている。
    // コピー元のまま数字部分を更新し忘れる、または文字まで含めてしまう（例:「PD2018851S」。
    // 本来は数字部分のみでよい）ミスがあったため、自社品番から求めた本来の数字部分と
    // 一致しているかを確認する（楽天・Yahoo!双方の全説明文・フリースペースが対象。
    // ページ作成担当者からのフィードバックより）。
    {
      const dixcelMatch = String(domValues["自社品番"] || "").match(/^dixcel-[a-z]*?(\d+)[a-z]*$/i);
      if (dixcelMatch) {
        const ownBareNumber = dixcelMatch[1];
        const lineupTargetKeys = [...((freeTextKeys && freeTextKeys.rakuten) || []), ...((freeTextKeys && freeTextKeys.yahoo) || [])];
        for (const key of lineupTargetKeys) {
          const text = domValues[key];
          if (!text) continue;
          const re = /dixcel\+([a-z0-9]+)/gi;
          let m;
          while ((m = re.exec(text))) {
            const found = m[1];
            if (found.toLowerCase() !== ownBareNumber.toLowerCase()) {
              addFinding(
                `dixcel_lineup_mismatch_${key}`,
                `「${key}」内の同一適合ラインナップのリンクに、自社品番の数字部分「${ownBareNumber}」とは異なる値「${found}」が入っています。コピー元のまま、または入力形式の誤りの可能性があります`,
                "yellow",
                { copyValue: ownBareNumber },
                key
              );
              break; // 同じ項目内で複数見つかっても1件にまとめる
            }
          }
        }
      }
    }

    // 2h. 【純正品番】見出しの直後が空欄のチェック
    // 商品説明文の「【純正品番】」という見出しの後に具体的な品番が続かず、見出しだけが
    // 残っているケースがある（コピー元からの編集時に品番の入力自体を忘れたもの。
    // ページ作成担当者からのフィードバックより）。見出し直後の行（<br>区切り）が
    // 空、または次の見出しに続く場合にイエローで指摘する。
    {
      const purePartNoTargetKeys = [...((freeTextKeys && freeTextKeys.rakuten) || []), ...((freeTextKeys && freeTextKeys.yahoo) || [])];
      const PURE_PARTNO_EMPTY_RE = /【純正品番】\s*(?:<br\s*\/?>\s*)*(?:【|$)/i;
      for (const key of purePartNoTargetKeys) {
        const text = domValues[key];
        if (!text) continue;
        if (PURE_PARTNO_EMPTY_RE.test(text)) {
          addFinding(
            `pure_partno_empty_${key}`,
            `「${key}」内の「【純正品番】」の直後に品番が入っていないようです。コピー元から編集する際に品番の入力を忘れていないか確認してください`,
            "yellow",
            {},
            key
          );
        }

        // 2h-2. 【純正品番】以降の品番の重複行チェック: コピー元の内容をそのまま
        // 複製してしまい、同じ品番の行がそのまま連続して重複しているケースがある。
        // 複数の車種で同じ純正品番を記載する（車種ごとに同じ品番が離れて登場する）のは
        // 正しい運用のため、隣接する行同士が完全に同じ場合だけを重複とみなす。
        const afterHeading = text.split(/【純正品番】/i)[1];
        if (afterHeading) {
          const lines = afterHeading
            .split(/<br\s*\/?>/gi)
            .map((line) => stripHtmlTags(line).trim())
            .filter((line) => line && line !== "・")
            .slice(0, 20); // 純正品番一覧より後の無関係な文章まで見てしまわないよう上限を設ける
          for (let i = 1; i < lines.length; i++) {
            if (normalizeForCompare(lines[i]) === normalizeForCompare(lines[i - 1])) {
              addFinding(
                `pure_partno_dup_${key}`,
                `「${key}」内の純正品番一覧に、同じ内容の行「${lines[i]}」が連続して重複しているようです`,
                "yellow",
                {},
                key
              );
              break; // 同じ項目内で複数重複があっても1件にまとめる
            }
          }
        }
      }
    }

    // 3. クロスモールURL混入チェック（正しいURLをコピーできるようにcopyValueを添える）
    const companyCodeForUrl = domValues["自社品番"];
    const correctYahooUrl = buildMallUrl(urlTemplates && urlTemplates.yahoo, companyCodeForUrl);
    const correctRakutenUrl = buildMallUrl(urlTemplates && urlTemplates.rakuten, companyCodeForUrl);

    for (const key of (freeTextKeys && freeTextKeys.yahoo) || []) {
      const urls = findUrlsMatching(domValues[key], RAKUTEN_HOST_RE);
      if (urls.length) {
        addFinding(
          `cross_url_yahoo_${key}`,
          `「${key}」（ヤフー側）に楽天のURLが混入しています: ${urls[0]}` +
            (correctYahooUrl ? `（正しいヤフーのURL: ${correctYahooUrl}）` : ""),
          "yellow",
          correctYahooUrl ? { copyValue: correctYahooUrl } : {},
          key
        );
      }
    }
    for (const key of (freeTextKeys && freeTextKeys.rakuten) || []) {
      const urls = findUrlsMatching(domValues[key], YAHOO_HOST_RE);
      if (urls.length) {
        addFinding(
          `cross_url_rakuten_${key}`,
          `「${key}」（楽天側）にヤフーのURLが混入しています: ${urls[0]}` +
            (correctRakutenUrl ? `（正しい楽天のURL: ${correctRakutenUrl}）` : ""),
          "yellow",
          correctRakutenUrl ? { copyValue: correctRakutenUrl } : {},
          key
        );
      }
    }

    // 4. 車種別タグ照合: 車種別タグは実際には#item_tag（商品タグ欄）ではなく、各説明文・
    // フリースペースの本文に「タグ1：【SBT00137】」のように手打ちで挿入する運用のため、
    // actualVehicleTags（本文から抽出済みの実際のタグ）を実データとして扱う。
    // - 自社品番がそのまま★リストに載っている場合は、そこに書かれたタグ一覧を正解として
    //   過不足をチェックする（従来のtag_missing/tag_extra）。
    // - ★リストに直接の行が無い新規商品などの場合は、代わりにキーワード一致による推奨候補
    //   （tagCandidateCodes、タグ候補上位3件）と比べて、それ以外のタグが本文にあれば
    //   コピー元のタグの残存を疑って警告する。
    const actualTags = actualVehicleTags || [];
    // 指摘から移動する先は、タグが実際に書かれている説明文・フリースペースの欄（見つからなければ従来どおり商品タグ欄）
    const tagFieldTarget = (tokens) => {
      const field = findVehicleTagField(domValues, tokens);
      return field ? { targetKey: field } : {};
    };
    if (requiredTags && requiredTags.length) {
      const actualSet = new Set(actualTags);
      const requiredSet = new Set(requiredTags);
      const missing = requiredTags.filter((t) => !actualSet.has(t));
      const extra = actualTags.filter((t) => !requiredSet.has(t));
      if (missing.length) {
        addFinding(
          "tag_missing",
          `車種別タグが不足しています: ${missing.join(", ")}`,
          "yellow",
          {},
          "商品タグ"
        );
      }
      if (extra.length) {
        addFinding(
          "tag_extra",
          `管理表にない車種別タグが設定されています: ${extra.join(", ")}。コピー元のタグが残っていないか確認してください`,
          "yellow",
          tagFieldTarget(extra),
          "商品タグ"
        );
      }
    } else if (actualTags.length && tagCandidateCodes && tagCandidateCodes.length) {
      const candidateSet = new Set(tagCandidateCodes);
      const unexpected = actualTags.filter((t) => !candidateSet.has(t));
      if (unexpected.length) {
        addFinding(
          "tag_unexpected",
          `ページ上のタグ「${unexpected.join("、")}」は、商品名等から車種一致するタグ候補（${truncateForDisplay(tagCandidateCodes.join("、"), 120)}）に含まれていません。コピー元のタグが残っていないか確認してください`,
          "yellow",
          tagFieldTarget(unexpected),
          "商品タグ"
        );
      }
    }

    // 4b. 自社品番の形式チェック（1.通販する蔵の商品マスター作成マニュアル [2]自社品番）
    // 半角英数字とハイフンのみ・大文字/アンダーバー不可・2〜32文字
    const companyCode = domValues["自社品番"];
    if (companyCode && !/^[a-z0-9-]{2,32}$/.test(companyCode)) {
      addFinding(
        "company_code_format",
        `自社品番「${companyCode}」の形式が不正です（半角小文字英数字とハイフンのみ・大文字/アンダーバー不可・2〜32文字）`,
        "red",
        {},
        "自社品番"
      );
    }

    // 4b-2. 楽天「カタログIDなしの理由」チェック（3-1.楽天市場ページ作成マニュアル[19]カタログID）
    //  - セット商品 → カタログIDの有無に関わらず「選択してください」（空欄）にする
    //    （運用変更により、カタログIDが入っていてもセット商品なら理由欄は空欄が正解になった）
    //  - セット商品以外でカタログIDが空欄 → 「5：該当商品コードなし」にする
    {
      const catalogId = domValues["楽天カタログID"];
      const catalogReason = domValues["楽天カタログIDなしの理由"];
      if (isSetProduct(domValues)) {
        if (!isZeroOrEmpty(catalogReason)) {
          addFinding(
            "catalog_id_reason_set",
            `セット商品のため楽天の「カタログIDなしの理由」は空欄（選択してください）にする必要があります（現在: ${catalogReason}）`,
            "yellow",
            { targetKey: "楽天カタログIDなしの理由" },
            "楽天カタログIDなしの理由セット商品"
          );
        }
      } else if (isZeroOrEmpty(catalogId) && normalizeForCompare(catalogReason) !== "5") {
        addFinding(
          "catalog_id_reason_missing",
          `楽天の「カタログID」が空欄です。正規のJANコードが無い場合は「カタログIDなしの理由」を「5：該当商品コードなし」にする必要があります（現在: ${catalogReason ? catalogReason : "(選択してください)"}）`,
          "red",
          {},
          "楽天カタログIDなしの理由"
        );
      }
    }

    // 4b-2a. セット商品のYahoo!「製品コード」「JANコード」空欄チェック
    //  - 4-1.Yahoo!ショッピングページ作成マニュアル[11][13]より、セット商品は正規JANコード・
    //    製品コードのどちらも存在しないため空欄で登録する（単品商品との等価性チェックは
    //    SET_EXEMPT_EQUALITY_KEYSで既にスキップしているが、スキップ＝空欄を強制する
    //    わけではないため、空欄チェック自体は別途必要。実際に製品コードへコピー元の値が
    //    残ったまま登録されていた事例より）。
    if (isSetProduct(domValues)) {
      const setBlankTargets = [
        { key: "Yahoo製品コード", label: "製品コード" },
        { key: "ヤフーJANコード", label: "JANコード" },
      ];
      for (const target of setBlankTargets) {
        const value = domValues[target.key];
        if (!isZeroOrEmpty(value)) {
          addFinding(
            `set_product_yahoo_blank_${target.key}`,
            `セット商品のためYahoo!の「${target.label}」は空欄にする必要があります（現在: ${value}）`,
            "yellow",
            {},
            target.key
          );
        }
      }
    }

    // 4b-0. セット商品らしいのに、セットフラグが「非セット」になっている（フラグが「セット」だと、Yahoo!の製品コード・
    // JANコードが空欄でも知らせないなど、確認の仕方が変わるため、フラグの付け忘れに気づけるようにする）。
    // セットフラグの欄が読めない（"0"以外）ときは確認しない。
    if (domValues["セットフラグ"] === "0") {
      const evidence = findSetLikeEvidence(domValues, managementMatch);
      if (evidence.length) {
        addFinding(
          "set_flag_not_set",
          `セット商品のようですが、セットフラグが「非セット」になっています（${evidence.slice(0, 3).join("、")}とあります）。セット商品の場合は、セットフラグを「セット」に変更してください（単品の商品なら、このままで問題ありません）`,
          "yellow",
          {},
          "セットフラグ"
        );
      }
    }

    // 4b-2b. 楽天「在庫切れ時納期」とYahoo!「在庫切れ時納期」の不一致チェック
    //  - 楽天側は文言を直接選ぶプルダウン（#template_9）で、選択肢の並び順＝管理番号（value）。
    //  - Yahoo!側（#lead_time_outstock）は同じ管理番号を手入力するだけの欄で、文言は出ない
    //    （値の意味はストアクリエイターProの「お届け情報設定」でしか確認できない）。
    //  - Yahoo!の番号は楽天の選択肢と同じ並び順で付けられているだけなので、本来両者の値は
    //    常に一致するはず。どの番号にすべきかをページレフェリー側で判断するのは難しいため、
    //    「食い違っていたら楽天の値をそのままYahoo!にコピーする」運用にする
    //    （実際に楽天「3」・Yahoo!「1」のまま登録されてしまった事例より）。
    {
      const rakutenLeadTime = domValues["楽天在庫切れ時納期"];
      const yahooLeadTime = domValues["Yahoo在庫切れ時納期"];
      if (!isZeroOrEmpty(rakutenLeadTime) && normalizeForCompare(rakutenLeadTime) !== normalizeForCompare(yahooLeadTime)) {
        const rakutenLabel = domValues["楽天在庫切れ時納期文言"];
        addFinding(
          "lead_time_outstock_mismatch",
          `楽天の「在庫切れ時納期」（${rakutenLeadTime}${rakutenLabel ? `：${rakutenLabel}` : ""}）とYahoo!の「在庫切れ時納期」管理番号（${yahooLeadTime ? yahooLeadTime : "(空欄)"}）が一致していません。Yahoo!には楽天と同じ番号「${rakutenLeadTime}」を入力してください`,
          "yellow",
          { copyValue: rakutenLeadTime, targetKey: "Yahoo在庫切れ時納期" },
          "楽天Yahoo在庫切れ時納期差異"
        );
      }
    }

    // 4b-3. 楽天「商品画像名称19・20」チェック: キャンペーン用に一時的に使う欄のため、
    // コピー元にキャンペーン用の画像URL/ALTが残ったまま新規登録されることがある。
    // 新規作成時は空欄である必要がある（ページ作成担当者からのフィードバックより）。
    {
      const campaignImageSlots = [
        { urlKey: "楽天商品画像19URL", altKey: "楽天商品画像19ALT", label: "商品画像名称19" },
        { urlKey: "楽天商品画像20URL", altKey: "楽天商品画像20ALT", label: "商品画像名称20" },
      ];
      for (const slot of campaignImageSlots) {
        if (!isZeroOrEmpty(domValues[slot.urlKey]) || !isZeroOrEmpty(domValues[slot.altKey])) {
          addFinding(
            `campaign_image_not_empty_${slot.urlKey}`,
            `楽天の「${slot.label}」（キャンペーン用画像欄）に何か入力されています。新規作成時は空欄にする必要があるため、コピー元の内容が残っていないか確認して削除してください`,
            "yellow",
            {},
            slot.urlKey
          );
        }
      }
    }

    // 4c. Yahoo!の送料設定と送料無料アイコンの整合性
    // （4-1.Yahoo!ショッピングページ作成マニュアル [16]重量・[23]送料無料より）
    const shipCode = normalizeForCompare(domValues["Yahoo重量"]);
    const freeFlag = normalizeForCompare(domValues["Yahoo送料無料"]);
    if (shipCode && freeFlag) {
      if (shipCode === "0" && freeFlag === "1") {
        addFinding(
          "yahoo_shipping_mismatch_free_but_separate",
          "Yahoo!の「重量」が「0」（送料別）なのに「送料無料」が設定されています。表示に相違が出るため確認してください",
          "red",
          {},
          "Yahoo送料無料"
        );
      } else if (shipCode === "1" && freeFlag === "0") {
        addFinding(
          "yahoo_shipping_mismatch_included_but_none",
          "Yahoo!の「重量」が「1」（送料込み）なのに「送料無料」が「なし」になっています。表示に相違が出るため確認してください",
          "red",
          {},
          "Yahoo送料無料"
        );
      } else if ((shipCode === "5000" || shipCode === "6000") && freeFlag === "1") {
        addFinding(
          "yahoo_shipping_mismatch_hitch_but_free",
          `Yahoo!の「重量」が「${shipCode}」（ヒッチメンバー等・実際には送料が別途発生）なのに「送料無料」が設定されています。表示に相違が出るため確認してください`,
          "red",
          {},
          "Yahoo送料無料"
        );
      }
    }

    // 4d. Amazon用編集項目（発送日数・配送パターン・販売価格等）
    // 新規作成時点ではAmazon側の入力は不要になったため、ASINの有無にかかわらず常に
    // 発送日数「0」・配送パターン「---（未選択）」・その他項目は空欄/未チェックである
    // 必要がある（ページ作成担当者からのフィードバックより。以前はASIN登録済みの場合に
    // 別の入力ルールがあったが、その運用は廃止された）。
    {
      const amazonUnusedSeverityKey = "Amazon不要入力";

      if (normalizeForCompare(domValues["Amazon発送日数"]) !== "0") {
        addFinding(
          "amazon_leadtime_not_zero",
          `Amazonの「発送日数」は0である必要があります（現在の値: ${domValues["Amazon発送日数"] || "(空欄)"}）`,
          "red",
          { targetKey: "Amazon発送日数" },
          amazonUnusedSeverityKey
        );
      }
      if (!isZeroOrEmpty(domValues["Amazon配送パターン"])) {
        addFinding(
          "amazon_shipping_pattern_not_empty",
          `Amazonの「配送パターン」は「---（未選択）」である必要があります（現在の値: ${domValues["Amazon配送パターン"]}）`,
          "red",
          { targetKey: "Amazon配送パターン" },
          amazonUnusedSeverityKey
        );
      }
      if (!isZeroOrEmpty(domValues["Amazon販売価格"])) {
        addFinding(
          "amazon_price_not_empty",
          `Amazonの「販売価格（税込）」は空欄である必要があります（現在の値: ${domValues["Amazon販売価格"]}）`,
          "red",
          { targetKey: "Amazon販売価格" },
          amazonUnusedSeverityKey
        );
      }
      // Amazonの「ポイント」「法人価格」は、常に空欄が必要なFIXED_RULE_CHECKS側の
      // ルールで一括してチェックする（ここで重複してチェックすると同じ内容が2件出てしまう）。
      if (!isZeroOrEmpty(domValues["Amazonメーカー希望小売価格"])) {
        addFinding(
          "amazon_msrp_not_empty",
          `Amazonの「メーカー希望小売価格（税込）」は空欄である必要があります（現在の値: ${domValues["Amazonメーカー希望小売価格"]}）`,
          "red",
          { targetKey: "Amazonメーカー希望小売価格" },
          amazonUnusedSeverityKey
        );
      }
      if (!isZeroOrEmpty(domValues["Amazonセール価格"])) {
        addFinding(
          "amazon_saleprice_not_empty",
          `Amazonの「セール価格（税込）」は空欄である必要があります（現在の値: ${domValues["Amazonセール価格"]}）`,
          "red",
          { targetKey: "Amazonセール価格" },
          amazonUnusedSeverityKey
        );
      }
      if (!isZeroOrEmpty(domValues["Amazonセール期間開始"]) || !isZeroOrEmpty(domValues["Amazonセール期間終了"])) {
        addFinding(
          "amazon_sale_period_not_empty",
          "Amazonの「セール期間」は空欄である必要があります",
          "red",
          { targetKey: "Amazonセール期間開始" },
          amazonUnusedSeverityKey
        );
      }
      if (domValues["Amazonギフト包装"] === "true") {
        addFinding(
          "amazon_giftwrap_checked",
          "Amazonの「ギフト（ギフト包装を行う）」のチェックは外す必要があります",
          "red",
          { targetKey: "Amazonギフト包装" },
          amazonUnusedSeverityKey
        );
      }
      if (domValues["Amazonギフトメッセージ"] === "true") {
        addFinding(
          "amazon_giftmessage_checked",
          "Amazonの「ギフト（ギフトメッセージを行う）」のチェックは外す必要があります",
          "red",
          { targetKey: "Amazonギフトメッセージ" },
          amazonUnusedSeverityKey
        );
      }
      if (domValues["Amazon並行輸入品"] === "true") {
        addFinding(
          "amazon_parallel_import_checked",
          "Amazonの「販売形態（並行輸入品）」のチェックは外す必要があります",
          "red",
          { targetKey: "Amazon並行輸入品" },
          amazonUnusedSeverityKey
        );
      }
    }

    // 5. セット整合性（簡易チェック＋管理表SKUとの一致確認）
    const skuRows = domValues.__skuRows || [];
    const mgmtSkuHeader = managementMatch ? managementMatch.columnMap["SKU"] : null;
    const mgmtSkuValue = mgmtSkuHeader ? managementMatch.row[mgmtSkuHeader] : null;

    const todayForMakerSize = formatTodayForMakerSize();

    if (skuRows.length === 0) {
      addFinding("sku_empty", "SKU情報が1件も登録されていません", "red", {}, "SKU情報");
    } else {
      const dispNos = new Set();
      // セット商品のSKU・正規JANは、他の商品と重ならない値なら何でもよい（ページ作成担当者より）。管理表のSKUとも
      // 自社品番とも一致を求めない。以前は、セット商品のSKUに「自社品番と一致している必要があります」（10/7追加。
      // メーカー名の接頭辞が抜けた値で楽天登録が失敗した事故の対策）と「管理表のSKUと一致しません」の2つの確認が
      // あり、管理表のセットのSKU欄は自社品番と違う値（スピージーは単品の品番「bac-hn19r」、ナビックの管理表の
      // 多くは「er266bs3-2set」のようにメーカー名なし）が書かれていることが多いため、どちらに直しても
      // もう一方が出て、指摘が入れ替わり続けていた。
      // 代わりに、管理表の他の行のSKUと同じ値になっていないか（コピー元の単品のSKU・JANが残っていないか）を確認する。
      const isSetForSku = isSetProduct(domValues);
      skuRows.forEach((sku, idx) => {
        if (!sku.skuCode) {
          addFinding(
            `sku_code_empty_${idx}`,
            `SKU情報 ${idx + 1}行目のSKUコードが空欄です`,
            "red",
            {},
            "SKU情報"
          );
        } else if (isSetForSku) {
          const owner = findOtherProductBySku ? findOtherProductBySku(sku.skuCode) : null;
          if (owner) {
            addFinding(
              `sku_code_duplicate_${idx}`,
              `SKU情報 ${idx + 1}行目のSKU「${sku.skuCode}」は、他の商品「${owner}」のSKUと同じです。セット商品のSKUは、他の商品と重ならない値にしてください`,
              "red",
              {},
              "SKU情報"
            );
          }
        } else if (!isZeroOrEmpty(mgmtSkuValue) && !valuesEqual(sku.skuCode, mgmtSkuValue)) {
          addFinding(
            `sku_code_mismatch_${idx}`,
            `SKU情報 ${idx + 1}行目のSKU「${sku.skuCode}」が管理表のSKU「${mgmtSkuValue}」と一致しません`,
            "red",
            { copyValue: mgmtSkuValue },
            "SKU情報"
          );
        }

        if (sku.janCode && !/^\d{8}(\d{5})?$/.test(sku.janCode.replace(/\s/g, ""))) {
          addFinding(
            `sku_jan_format_${idx}`,
            `SKU情報 ${idx + 1}行目の正規JAN「${sku.janCode}」の桁数が不自然です`,
            "yellow",
            {},
            "SKU情報"
          );
        } else if (sku.janCode && isSetForSku) {
          const owner = findOtherProductBySku ? findOtherProductBySku(sku.janCode) : null;
          if (owner) {
            addFinding(
              `sku_jan_duplicate_${idx}`,
              `SKU情報 ${idx + 1}行目の正規JAN「${sku.janCode}」は、他の商品「${owner}」のSKU（JAN）と同じです。セット商品は、他の商品と重ならない値にするか、空欄にしてください`,
              "red",
              {},
              "SKU情報"
            );
          }
        } else if (sku.janCode && !isZeroOrEmpty(mgmtSkuValue) && !valuesEqual(sku.janCode, mgmtSkuValue)) {
          addFinding(
            `sku_jan_mismatch_${idx}`,
            `SKU情報 ${idx + 1}行目の正規JAN「${sku.janCode}」が管理表のSKU「${mgmtSkuValue}」と一致しません`,
            "red",
            { copyValue: mgmtSkuValue },
            "SKU情報"
          );
        }

        // セット商品は、SKU情報の「発注種別」を空欄にする（選択肢は空欄と「一括発注」。発注の欄が無い画面ではundefined）。
        if (isSetForSku && sku.orderType !== undefined && String(sku.orderType) !== "") {
          addFinding(
            `sku_ordertype_set_${idx}`,
            `SKU情報 ${idx + 1}行目の「発注種別」が空欄になっていません（現在: ${sku.orderTypeText || sku.orderType}）。セット商品は、発注種別を空欄にします`,
            "yellow",
            {},
            "SKU情報の発注種別"
          );
        }

        if (sku.dispNo) {
          if (dispNos.has(sku.dispNo)) {
            addFinding(
              `sku_dispno_dup_${idx}`,
              `SKU情報の表示順「${sku.dispNo}」が重複しています`,
              "yellow",
              {},
              "SKU情報"
            );
          }
          dispNos.add(sku.dispNo);
        }

        // 新規作成時点ではAmazonへの入力は不要になったため、ASINは空欄である必要がある
        // （ページ作成担当者からのフィードバックより）。
        if (sku.asin) {
          addFinding(
            `sku_asin_not_empty_${idx}`,
            `SKU情報 ${idx + 1}行目のASIN「${sku.asin}」が入力されています。新規作成時は空欄にする必要があります`,
            "red",
            {},
            "SKU情報"
          );
        }

        // 1.通販する蔵の商品マスター作成マニュアル sku_data [9]メーカーサイズ:
        // 新規作成時は「登録日」だけが入っているはず。コピー元の日付がそのまま
        // 残っている（今日の日付になっていない）場合、空欄のまま未入力の場合、
        // および今日の日付の後に別の日付の断片等が余分にくっついて残っている場合
        // （例:「2026/09/14登録04登録」。コピー元の値が完全に上書きされず末尾に
        // 残ったケース）、いずれも更新し忘れの可能性がある。startsWithだと末尾の
        // 余分な残存に気づけないため、完全一致で判定する。
        // 前日以前に作成したページを翌日以降に確認すると、正しく入力されていても今日の日付では
        // ないため必ず指摘される。そのため重大度はSKU情報（レッド）ではなく、この項目専用の設定
        // （初期値イエロー）で判定する（ページ作成担当者からのフィードバックより）。
        if (normalizeText(sku.makerSize).trim() !== `${todayForMakerSize}登録`) {
          const message = sku.makerSize
            ? `SKU情報 ${idx + 1}行目の「メーカーサイズ」が今日の日付になっていません（コピー元の日付「${sku.makerSize}」が残っている可能性があります。新規作成時は「${todayForMakerSize}登録」のように今日の日付を入力してください。前日以前に作成した商品で、作成した日の日付が入っている場合は問題ありません）`
            : `SKU情報 ${idx + 1}行目の「メーカーサイズ」が空欄です。新規作成時は「${todayForMakerSize}登録」のように今日の日付を入力してください`;
          addFinding(
            `sku_makersize_stale_${idx}`,
            message,
            "yellow",
            { copyValue: `${todayForMakerSize}登録`, targetKey: "SKU情報" },
            "SKU情報のメーカーサイズ"
          );
        }

        // sku_data [19]最高点・[20]発注点: 新規作成時はどちらも「0」（空欄）である必要がある
        if (!isZeroOrEmpty(sku.maxPoint)) {
          addFinding(
            `sku_maxpoint_nonzero_${idx}`,
            `SKU情報 ${idx + 1}行目の「最高点」が「0」になっていません。新規作成時は「0」にする必要があります`,
            "red",
            {},
            "SKU情報"
          );
        }
        if (!isZeroOrEmpty(sku.orderPoint)) {
          addFinding(
            `sku_orderpoint_nonzero_${idx}`,
            `SKU情報 ${idx + 1}行目の「発注点」が「0」になっていません。新規作成時は「0」にする必要があります`,
            "red",
            {},
            "SKU情報"
          );
        }
      });
    }

    // 6. 新規登録時の固定ルールチェック（管理表とは無関係の業務ルール）
    // メーカー直送品（商品名/商品名略称に「【直送】」が入っている）は、どの配送業者に
    // なるか不明なため配送方法セット管理番号を選択できない。未設定でも問題ないため
    // このチェックだけ対象外にする。
    const isDirectShipProduct =
      /【直送】/.test(domValues["商品名"] || "") || /【直送】/.test(domValues["商品名略称"] || "");
    for (const rule of fixedRuleChecks || []) {
      if (rule.domKey === "楽天配送方法セット管理番号" && isDirectShipProduct) continue;
      const actual = domValues[rule.domKey];
      if (rule.expectedValue !== undefined) {
        if (!valuesEqual(actual, rule.expectedValue)) {
          addFinding(rule.domKey, rule.message, "red");
        }
      } else if (rule.expectedZeroOrEmpty) {
        // 空欄で保存すると、する蔵側の仕様で自動的に「0」が入る数値項目向け。
        // 空欄・「0」のどちらも正しい状態として扱う。
        if (!isZeroOrEmpty(actual)) {
          addFinding(rule.domKey, rule.message, "red");
        }
      } else if (rule.expectedChecked !== undefined) {
        const isChecked = actual === "true" || actual === true;
        if (isChecked !== rule.expectedChecked) {
          addFinding(rule.domKey, rule.message, "red");
        }
      } else if (rule.expectedNotEmpty) {
        if (isZeroOrEmpty(actual)) {
          addFinding(rule.domKey, rule.message, "yellow");
        }
      } else if (rule.reminderIfNotEmpty) {
        if (!isZeroOrEmpty(actual)) {
          addFinding(rule.domKey, rule.message, "yellow");
        }
      }
    }

    // 7. 別画面（楽天「SKU別 商品情報」「商品属性設定」、セット商品の「セット構成」）チェック
    // どれもメイン画面のボタンから開く別画面で、メイン画面で一度登録した後でないと入力できない。
    // content.js側で保存済みの内容を読み込んで渡してもらい、ここで判定する（rakutenSubpages・
    // setCompositionが無い＝読み込み処理を通っていない場合は何もしない）。
    // 問題が無かった別画面は、正しく設定されていることが分かるようグリーンで表示する。
    if (rakutenSubpages) {
      checkRakutenSubpages(rakutenSubpages, attributeRules, domValues["自社品番"], addFinding, addOk, isSet, partNumberContext);
    }
    if (setComposition) {
      checkSetComposition(setComposition, domValues["メーカー品番"], addFinding, addOk);
    }

    return findings;
  }

  // addFindingを包んで、検出した問題の数を数える（重大度設定で「なし」にして表示しないものも
  // 数える）。問題が1つも無かった別画面だけをグリーンにするために使う。
  function countIssues(addFinding) {
    let count = 0;
    return {
      report(...args) {
        count += 1;
        addFinding(...args);
      },
      get count() {
        return count;
      },
    };
  }

  const SUBPAGE_UNAVAILABLE_SEVERITY_KEY = "楽天SKU別・商品属性の確認不可";
  const SAVED_STATE_NOTE = "※各画面で「更新」ボタンを押して保存済みの内容で判定しています";

  function lastGenreSegment(genreName) {
    const parts = String(genreName || "").split(/[＞>]/);
    return parts[parts.length - 1].trim();
  }

  function emptySkuCodes(row) {
    return Object.keys(row.bySku).filter((sku) => !row.bySku[sku].filled);
  }

  function skuSuffix(row, emptySkus) {
    return Object.keys(row.bySku).length > 1 ? `、SKU: ${emptySkus.join("・")}` : "";
  }

  // 指摘をクリックしたときの移動先。メイン画面（保存済みの内容を読み込んで判定）では
  // その画面を開くボタンへ、サブ画面そのもの（live: 入力中の内容で判定）では該当する入力欄へ。
  // サブ画面で入力欄を特定できない指摘（決め事が未設定など）は移動先なしにする。
  function subpageTarget(live, buttonKey, targetName) {
    if (!live) return { targetKey: buttonKey };
    return targetName ? { targetName } : {};
  }

  // isSet: セット商品か（登録前のお知らせに「セット構成の登録」も含めるため）
  function checkRakutenSubpages(subpages, attributeRules, companyCode, addFinding, addOk, isSet, partNumberContext) {
    if (!subpages.registered) {
      const screens = isSet
        ? "「SKU別 商品情報」「商品属性設定」の入力と、「セット構成の登録」"
        : "「SKU別 商品情報」「商品属性設定」の入力";
      addFinding(
        "rakuten_subpages_before_register",
        `メイン画面の登録後に表示される${screens}も必要です。登録後にもう一度「確認する」を押して、入力漏れが無いか確認してください`,
        "yellow",
        {},
        "楽天SKU別・商品属性の登録後リマインド"
      );
      return;
    }

    const ownCode = String(companyCode || "").trim();

    const skuIssues = countIssues(addFinding);
    checkSkuSubpage(subpages.sku, ownCode, skuIssues.report, false);
    const sku = subpages.sku;
    if (skuIssues.count === 0 && sku && sku.ok && sku.skus.length) {
      addOk(
        "rakuten_sku_ok",
        sku.skus.length === 1
          ? `「SKU別 商品情報」のSKU管理番号は自社品番「${ownCode}」と一致しています`
          : `「SKU別 商品情報」のSKU管理番号はすべて入力されています（SKU ${sku.skus.length}件）`,
        { targetKey: "楽天SKU別商品情報ボタン" }
      );
    }

    const genreIssues = countIssues(addFinding);
    checkGenreSubpage(subpages.genre, attributeRules, genreIssues.report, false, partNumberContext);
    const genre = subpages.genre;
    if (genreIssues.count === 0 && genre && genre.ok && genre.genres.length) {
      const genreLabels = genre.genres
        .map((g) => `ジャンル${g.genreId}${g.genreName ? `：${lastGenreSegment(g.genreName)}` : ""}`)
        .join("、");
      addOk(
        "rakuten_genre_ok",
        `「商品属性設定」は正しく設定されています（必須項目・決め事のオレンジ項目すべて入力済み／${genreLabels}）`,
        { targetKey: "楽天商品属性設定ボタン" }
      );
    }
  }

  // sku: subpages.parseSkuPageの戻り値。live（その画面自体で入力中の内容を判定）かどうかで
  // 移動先と、保存済みの内容で判定している旨の注記の有無だけが変わる。
  function checkSkuSubpage(sku, ownCode, addFinding, live) {
    const note = live ? "" : SAVED_STATE_NOTE;
    const target = (targetName) => subpageTarget(live, "楽天SKU別商品情報ボタン", targetName);
    if (!sku || !sku.ok) {
      addFinding(
        "rakuten_sku_page_unavailable",
        `「SKU別 商品情報」の画面を読み込めなかったため、SKU管理番号を確認できませんでした${sku && sku.error ? `（${sku.error}）` : ""}。画面を開いて直接確認してください`,
        "yellow",
        target(),
        SUBPAGE_UNAVAILABLE_SEVERITY_KEY
      );
      return;
    }
    // SKUが1件も無い場合はメイン画面のSKU情報側（sku_empty）で既に指摘しているため何もしない
    sku.skus.forEach((s, idx) => {
      if (!s.skuManageNo) {
        addFinding(
          `rakuten_sku_manage_no_empty_${idx}`,
          `「SKU別 商品情報」のSKU管理番号が空欄です（SKU: ${s.skuCode}）。自社品番${ownCode ? `「${ownCode}」` : ""}を入力してください。${note}`,
          "red",
          Object.assign({ copyValue: ownCode }, target(s.targetName)),
          "楽天SKU管理番号"
        );
      } else if (sku.skus.length === 1 && ownCode && s.skuManageNo !== ownCode) {
        // 複数SKU（カラー・サイズ違い等）の商品はSKUごとに別の管理番号になるため、
        // 自社品番との一致まで求めるのは1SKUの商品だけにする。
        addFinding(
          `rakuten_sku_manage_no_mismatch_${idx}`,
          `「SKU別 商品情報」のSKU管理番号「${s.skuManageNo}」が自社品番「${ownCode}」と一致しません。コピー元の値が残っていないか確認してください`,
          "red",
          Object.assign({ copyValue: ownCode }, target(s.targetName)),
          "楽天SKU管理番号"
        );
      }
    });
  }

  // genre: subpages.parseGenrePageの戻り値。liveについてはcheckSkuSubpageと同じ。
  // 複数SKUで空欄のSKUが複数ある場合、移動先はそのうち最初のSKUの入力欄にする。
  function checkGenreSubpage(genre, attributeRules, addFinding, live, partNumberContext) {
    const note = live ? "" : SAVED_STATE_NOTE;
    const target = (targetName) => subpageTarget(live, "楽天商品属性設定ボタン", targetName);
    if (!genre || !genre.ok) {
      addFinding(
        "rakuten_genre_page_unavailable",
        `「商品属性設定」の画面を読み込めなかったため、商品属性を確認できませんでした${genre && genre.error ? `（${genre.error}）` : ""}。画面を開いて直接確認してください`,
        "yellow",
        target(),
        SUBPAGE_UNAVAILABLE_SEVERITY_KEY
      );
      return;
    }
    if (!genre.genres.length) {
      addFinding(
        "rakuten_genre_none",
        "「商品属性設定」に現在のジャンルが表示されていません。楽天のジャンルIDが設定されているか確認してください",
        "red",
        target(),
        "楽天商品属性の必須項目"
      );
      return;
    }

    let rulesMissingReported = false;
    genre.genres.forEach((g) => {
      const genreLabel = `ジャンル${g.genreId}${g.genreName ? `：${lastGenreSegment(g.genreName)}` : ""}`;

      g.rows
        .filter((row) => row.required)
        .forEach((row) => {
          const emptySkus = emptySkuCodes(row);
          if (!emptySkus.length) return;
          addFinding(
            `rakuten_attr_required_${g.genreId}_${row.label}`,
            `「商品属性設定」の必須項目「${row.label}」が空欄です（${genreLabel}${skuSuffix(row, emptySkus)}）。${note}`,
            "red",
            target(row.bySku[emptySkus[0]].targetName),
            "楽天商品属性の必須項目"
          );
        });

      // 「メーカー型番」「ブランド名」が、この商品のものになっているか（コピー元の値が残っている、違う文字が混ざっている等）。
      // 管理表の行が分からないとき（管理表を読み込んでいない・管理表に無い商品）は確認しない。
      //  ・メーカー型番: 値全体が、管理表の品番（セットなら構成品の品番）と同じ。他の商品の品番なら、その商品を添えて知らせる
      //  ・ブランド名: 管理表のメーカー、または自社品番の頭（speasy-… の「speasy」）と合っている
      if (partNumberContext) {
        const rowOf = (label) => g.rows.find((r) => normalizeForCompare(r.label) === normalizeForCompare(label));
        const makerRow = partNumberContext.hasPartNo ? rowOf("メーカー型番") : null;
        if (makerRow) {
          Object.keys(makerRow.bySku).forEach((sku) => {
            const value = String(makerRow.bySku[sku].value || "").trim();
            if (!value || partNumberContext.matchesOwn(value)) return;
            const other = partNumberContext.findOther(value);
            const skuLabel = Object.keys(makerRow.bySku).length > 1 ? `（SKU: ${sku}）` : "";
            addFinding(
              other ? `rakuten_attr_maker_other_${g.genreId}_${sku}` : `rakuten_attr_maker_mismatch_${g.genreId}_${sku}`,
              other
                ? `「商品属性設定」の「メーカー型番」に、他の商品${other.code ? `「${other.code}」` : ""}の品番「${other.token}」が入っています${skuLabel}（この商品の品番: ${partNumberContext.ownLabel}）。コピー元の値が残っていないか確認してください。${note}`
                : `「商品属性設定」の「メーカー型番」「${value}」が、管理表の品番「${partNumberContext.ownLabel}」と一致しません${skuLabel}。この商品の品番${partNumberContext.suggest !== partNumberContext.ownLabel ? `「${partNumberContext.suggest}」` : ""}を入力してください。${note}`,
              "yellow",
              Object.assign({ copyValue: partNumberContext.suggest }, target(makerRow.bySku[sku].targetName)),
              "商品属性のメーカー型番"
            );
          });
        }
        const brandRow = partNumberContext.matchesBrand ? rowOf("ブランド名") : null;
        if (brandRow) {
          Object.keys(brandRow.bySku).forEach((sku) => {
            const value = String(brandRow.bySku[sku].value || "").trim();
            if (!value || partNumberContext.matchesBrand(value)) return;
            const skuLabel = Object.keys(brandRow.bySku).length > 1 ? `（SKU: ${sku}）` : "";
            addFinding(
              `rakuten_attr_brand_mismatch_${g.genreId}_${sku}`,
              `「商品属性設定」の「ブランド名」「${value}」が、この商品の${partNumberContext.brandLabel}と合っていません${skuLabel}。コピー元の商品のブランド名が残っていないか確認してください。${note}`,
              "yellow",
              target(brandRow.bySku[sku].targetName),
              "商品属性のブランド名"
            );
          });
        }
      }

      if (!attributeRules || !attributeRules.genres || !attributeRules.groups) {
        if (!rulesMissingReported) {
          rulesMissingReported = true;
          addFinding(
            "rakuten_attr_rules_missing",
            "商品属性の決め事ファイルが未設定のため、オレンジ背景の推奨項目が入力されているかは確認できていません（設定画面「②-2 商品属性の決め事ファイル」で読み込んでください）",
            "yellow",
            target(),
            SUBPAGE_UNAVAILABLE_SEVERITY_KEY
          );
        }
        return;
      }
      const genreRule = attributeRules.genres[g.genreId];
      if (!genreRule) {
        addFinding(
          `rakuten_attr_genre_unknown_${g.genreId}`,
          `${genreLabel} が決め事の「★ジャンル一覧」に載っていないため、入力すべき推奨項目（オレンジ）を確認できませんでした。決め事への追加が必要か管理者に確認してください`,
          "yellow",
          target(),
          SUBPAGE_UNAVAILABLE_SEVERITY_KEY
        );
        return;
      }
      const groupRule = attributeRules.groups[genreRule.group];
      if (!groupRule) {
        addFinding(
          `rakuten_attr_group_unknown_${g.genreId}`,
          `グループ「${genreRule.group}」が決め事の「★属性早見表」に見当たらないため、入力すべき推奨項目（オレンジ）を確認できませんでした`,
          "yellow",
          target(),
          SUBPAGE_UNAVAILABLE_SEVERITY_KEY
        );
        return;
      }

      groupRule.orange.forEach((attrName) => {
        const row = g.rows.find((r) => normalizeForCompare(r.label) === normalizeForCompare(attrName));
        if (!row) {
          addFinding(
            `rakuten_attr_orange_not_found_${g.genreId}_${attrName}`,
            `決め事でオレンジ（入力が必要）の「${attrName}」が、「商品属性設定」の画面に見当たりませんでした（グループ: ${genreRule.group}、${genreLabel}）。楽天側で項目名が変わっていないか確認してください`,
            "yellow",
            target(),
            SUBPAGE_UNAVAILABLE_SEVERITY_KEY
          );
          return;
        }
        if (row.required) return; // 必須項目として上で判定済み
        const emptySkus = emptySkuCodes(row);
        if (!emptySkus.length) return;
        addFinding(
          `rakuten_attr_orange_${g.genreId}_${attrName}`,
          `「商品属性設定」の「${attrName}」が空欄です。決め事（★属性早見表）でオレンジ＝入力が必要な項目です（グループ: ${genreRule.group}、${genreLabel}${skuSuffix(row, emptySkus)}）。${note}`,
          "red",
          target(row.bySku[emptySkus[0]].targetName),
          "楽天商品属性のオレンジ項目"
        );
      });
    });
  }

  // 「SKU別 商品情報」「商品属性設定」の画面そのもので「確認する」を押したときの判定。
  // 管理表との照合などメイン画面用の確認はできないため、その画面の入力欄だけを、まだ「更新」
  // していない入力中の内容（parsedはsubpagesのparse○○Page(…, { live: true })の戻り値）で
  // 確認する。判定内容と重大度設定は、メイン画面での確認（checkRakutenSubpages）と同じ。
  // partNumberContext: 管理表の品番・メーカーとの照合用（buildPartNumberContextの戻り値。管理表が無ければ省略）。
  function runSubpageChecks(params) {
    const { subpageType, parsed, companyCode, attributeRules, severityMap, partNumberContext } = params;
    const { findings, addFinding } = createFindingCollector(severityMap);
    if (subpageType === "sku") {
      checkSkuSubpage(parsed, String(companyCode || "").trim(), addFinding, true);
    } else if (subpageType === "genre") {
      checkGenreSubpage(parsed, attributeRules, addFinding, true, partNumberContext);
    } else {
      throw new Error(`runSubpageChecks: 未対応の画面です（${subpageType}）`);
    }
    return findings;
  }

  // ---------- セット構成 ----------
  // セット商品の構成品は、メーカー品番を「+」で区切った品番（同じ品番が2つあれば数量2）。
  // 「SR-7820 2set」「ER266BS3 2セット」のように、品番の後ろに空白を挟んで「数字＋set/セット」が
  // 付いている場合はその数量。「M4×8Ti」「VSTK6-X1EA2」のように×やXを含む普通の品番を数量と
  // 取り違えないよう、数量として読むのはこの書き方だけにする。
  const SET_QUANTITY_SUFFIX_RE = /^(.+?)\s+(\d+)\s*(?:個|本|枚|組)?\s*(?:set|セット)$/i;
  const SET_TARGET = { targetKey: "セット構成の登録ボタン" };
  const SET_SAVED_NOTE = "※セット構成の画面で「登録」した内容で判定しています";

  // 品番の比較用キー（大文字小文字・全角半角・空白・ハイフン類の違いは無視する）
  function partNumberKey(code) {
    return String(code || "")
      .normalize("NFKC")
      .toUpperCase()
      .replace(/[\s\-‐‑‒–—―−]/g, "");
  }

  // 戻り値: [{ code, key, qty }]（同じ品番はまとめて数量を合計）
  function parseSetComposition(makerCode) {
    const items = [];
    String(makerCode || "")
      .normalize("NFKC")
      .split("+")
      .map((token) => token.trim())
      .filter(Boolean)
      .forEach((token) => {
        const m = token.match(SET_QUANTITY_SUFFIX_RE);
        const code = m ? m[1].trim() : token;
        const key = partNumberKey(code);
        if (!key) return;
        const qty = m ? parseInt(m[2], 10) : 1;
        const existing = items.find((item) => item.key === key);
        if (existing) existing.qty += qty;
        else items.push({ code, key, qty });
      });
    return items;
  }

  // 品番に、括弧の中に構成品の部品番号を「+」でつないで書く形（「ZN6 86/ZC6 BRZ (FG55W+FG50W)」。PIAAのスノーワイパーのセット等）が
  // あるとき、その括弧の中の文字列を返す。構成品が、どれも数字を含む部品番号らしい語（ハイフンを除いて3文字以上。「SH-1」のような
  // 短い付属品の品番も含む）で、そのうち1つは4文字以上の括弧だけを対象にする
  // （「(バン/ワゴン)」のような車種の説明、「(H27.7~H30.8)」のような年式、「(2WD+4WD)」のような駆動方式の括弧は除く）。
  function bracketedPartNumbers(text) {
    const found = [];
    String(text || "")
      .normalize("NFKC")
      .replace(/\(([^()]*)\)/g, (_, inner) => {
        const content = inner.trim();
        const items = content.split("+").map((t) => t.trim());
        const isPartNo = (t) => partNumberKey(t).length >= 3 && /\d/.test(t) && !/[~～.]/.test(t);
        if (items.length >= 2 && items.every(isPartNo) && items.some((t) => partNumberKey(t).length >= 4)) found.push(content);
        return "";
      });
    return found;
  }

  // ---------- 説明文の1行目（最初の「・」の文）----------
  // 商品説明文の先頭には、「・三恵工業 ラックエンド SR-7820 2個セットです。」「・スピージーのドライブシャフトブーツ、BAC-TG01Rです。」
  // のように、メーカー・商品名・品番を書いた1文が入り、PC版もスマホ版も同じ文になる。その文（1行目）を取り出す。
  // 見出し「商品説明」（<b>商品説明</b>）より後ろの、行頭（タグ・空白を除いて）の最初の「・」から、<br>・閉じタグ・空行・次の「・」の
  // 行頭のどれかの手前まで。見出しより前（ベースキャリアの構成品の一覧「・前バー：XB130BK」等）は対象にしない。
  // タグは除くが、改行（文の途中の改行を見つけるため）と空白（半角・全角の違いを見つけるため）はそのまま残す。
  // 見出し「商品説明」・「・」の行が無ければnull。
  function extractFirstBullet(html) {
    const whole = String(html || "").replace(/\r\n?/g, "\n");
    const heading = /<b>\s*商品説明\s*<\/b>/i.exec(whole);
    if (!heading) return null;
    const s = whole.slice(heading.index + heading[0].length);
    const start = /(^|\n)[ \t]*(?:<[^>]*>[ \t]*)*・/.exec(s);
    if (!start) return null;
    const rest = s.slice(start.index + start[0].length);
    const end = /<br|<\/|\n[ \t]*\n|\n[ \t]*(?:<[^>]*>[ \t]*)*・/i.exec(rest);
    const body = end ? rest.slice(0, end.index) : rest;
    return ("・" + body.replace(/<[^>]*>/g, ""))
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'")
      .split("\n")
      .map((l) => l.replace(/^[ \t]+|[ \t]+$/g, ""))
      .join("\n")
      .replace(/\n+$/, "");
  }

  // 1行目をメッセージに出すための表示用（改行は「⏎」、全角スペースは「□」）。長いときは違いのある付近だけにする。
  function showFirstBullet(line, other) {
    const mark = (s) => String(s).replace(/\n/g, "⏎").replace(/\u3000/g, "□");
    const a = mark(line);
    if (a.length <= 60 || other === undefined) return a.length <= 60 ? a : a.slice(0, 60) + "…";
    const b = mark(other);
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i++;
    const from = Math.max(0, i - 15);
    return (from > 0 ? "…" : "") + a.slice(from, i + 30) + (i + 30 < a.length ? "…" : "");
  }

  // 管理表の品番から、1行目に書かれているはずの部品番号を取り出す（「SR-2920-M 2set」→ SR-2920-M、「A+B」→ A・B、
  // 「ZN6 86/ZC6 BRZ (FG55W+FG50W)」→ FG55W・FG50W）。英数字とハイフン等だけの、数字を含む4文字以上の語だけ。
  function firstLinePartNumbers(ownPartNo) {
    const text = String(ownPartNo || "").normalize("NFKC");
    const out = [];
    const add = (raw) => {
      const code = raw.trim().replace(/\s+\d*\s*(?:個|本|枚|組)?\s*(?:set|セット)$/i, "").trim();
      if (/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(code) && code.length >= 4 && /\d/.test(code) && !out.includes(code)) out.push(code);
    };
    text.split("+").forEach(add);
    bracketedPartNumbers(text).forEach((inner) => inner.split("+").forEach(add));
    return out;
  }

  // 1行目の中の自社の品番を確認する。戻り値: null（問題なし・品番が書かれていないので確認しない）または
  //  { type: "spacing", token, side: "前"|"後", full: 全角スペースか, context } ＝品番の前後が半角スペース・句読点で区切られていない
  //     （検索にかかるよう、「ラックエンド SR-2920-M 2個セット」のように品番の前後は半角スペースで区切る。「、BAC-TG01Rです。」
  //      のように読点の後・「です」の前は、そのままでよい）
  //  { type: "mismatch", token, word } ＝品番が別の語の一部になっている（「BAC-HN21R」が「BAC-HN21RR」になっている等）
  function checkFirstBulletPartNumber(line, tokens) {
    const FULL = "\uE000"; // 全角スペースだけは、NFKCで半角スペースにならないよう印を付けて残す
    const text = String(line).replace(/\u3000/g, FULL).normalize("NFKC");
    const BEFORE_OK = "、，,・(（「【［[/／:：+＋";
    const AFTER_OK = "、，,。.)）」】］]/／:：+＋(（";
    let mismatch = null;
    for (const token of tokens) {
      const re = new RegExp(escapeRegExp(token).replace(/-/g, "[-‐‑‒–—―−]"), "gi");
      let m;
      while ((m = re.exec(text))) {
        const i = m.index;
        const n = m[0].length;
        const head = text.slice(0, i);
        const rest = text.slice(i + n);
        const longerBefore = /[A-Za-z0-9_]$/.test(head) || /[A-Za-z0-9][-.]$/.test(head);
        const longerAfter = /^[A-Za-z0-9_]/.test(rest) || /^[-.‐‑‒–—―−][A-Za-z0-9]/.test(rest);
        if (longerBefore || longerAfter) {
          if (!mismatch) {
            let from = i;
            let to = i + n;
            while (from > 0 && /[A-Za-z0-9._-]/.test(text[from - 1])) from--;
            while (to < text.length && /[A-Za-z0-9._-]/.test(text[to])) to++;
            mismatch = { type: "mismatch", token, word: text.slice(from, to) };
          }
          continue;
        }
        const prev = head.slice(-1);
        const next = rest.slice(0, 1);
        const context = text.slice(Math.max(0, i - 8), i + n + 8).replace(new RegExp(FULL, "g"), "□");
        if (prev === FULL || (prev !== "" && prev !== " " && prev !== "\n" && !BEFORE_OK.includes(prev))) {
          return { type: "spacing", token, side: "前", full: prev === FULL, context };
        }
        if (next === FULL || (next !== "" && next !== " " && next !== "\n" && !AFTER_OK.includes(next) && !rest.startsWith("です"))) {
          return { type: "spacing", token, side: "後", full: next === FULL, context };
        }
      }
    }
    return mismatch;
  }

  // 1行目の文が、最初の「。」より前で改行されている（「…BAC-TG01R」の次の行に「です。」が入っている等）
  function firstBulletBroken(line) {
    const nl = String(line).indexOf("\n");
    if (nl === -1) return false;
    const end = String(line).indexOf("。");
    return end === -1 || nl < end;
  }

  // 片方の品番の前にだけ英字2文字以上が付いている（THULEの「TH7105」と「7105」、「THKIT5475」と
  // 「5475」のように、同じ商品でもメーカー品番の書き方が商品によって違うもの）。末尾の色記号等が
  // 違うもの（XB130とXB130BK）は別の商品として扱う。
  function differsOnlyByAlphaPrefix(a, b) {
    const [longer, shorter] = a.length >= b.length ? [a, b] : [b, a];
    if (longer === shorter || !longer.endsWith(shorter)) return false;
    if (shorter.length < 3 || !/\d/.test(shorter)) return false;
    return /^[A-Z]{2,}$/.test(longer.slice(0, longer.length - shorter.length));
  }

  function escapeRegExp(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  // 子商品名の中に品番がそのまま含まれているか（前後が英数字でないこと。XB130がXB130BKに
  // 一致しないようにする）
  function nameContainsPartNumber(name, code) {
    const hay = String(name || "").normalize("NFKC").toUpperCase();
    const needle = String(code || "").normalize("NFKC").toUpperCase().trim();
    if (!needle) return false;
    return new RegExp(`(^|[^A-Z0-9])${escapeRegExp(needle)}($|[^A-Z0-9])`).test(hay);
  }

  // 子商品がメーカー品番から読み取った品番と同じ商品かどうか。数字が小さいほど確かな一致。
  // 1: 一致 2: 英字の接頭辞だけ違う 3: 子商品にメーカー品番が無く、子商品名に品番が含まれる 0: 別の商品
  function setPartMatchLevel(item, child) {
    if (child.makerKey) {
      if (child.makerKey === item.key) return 1;
      return differsOnlyByAlphaPrefix(child.makerKey, item.key) ? 2 : 0;
    }
    return nameContainsPartNumber(child.name, item.code) ? 3 : 0;
  }

  // 子商品の行を品番ごとにまとめる（同じ商品が複数行に分けて登録されている場合は数量を合計）
  function groupSetChildren(children) {
    const groups = [];
    children.forEach((c) => {
      const makerKey = partNumberKey(c.makerCode);
      const groupKey = makerKey || `#${String(c.code).toLowerCase()}`;
      let group = groups.find((g) => g.groupKey === groupKey);
      if (!group) {
        group = { groupKey, makerKey, makerCode: c.makerCode, name: c.name, code: c.code, qty: 0, qtyInvalid: false, rows: 0 };
        groups.push(group);
      }
      group.rows += 1;
      if (c.qty === null) group.qtyInvalid = true;
      else group.qty += c.qty;
    });
    return groups;
  }

  // メーカー品番から読み取った構成品（expectedItems）と、セット構成に登録されている子商品の突き合わせ。
  // 確かな一致から順に組み合わせる。戻り値: { pairs: [{ item, child }], missing: [item], extra: [child] }
  // （pairsはメーカー品番の並び順）
  function compareSetComposition(expectedItems, children) {
    const pending = expectedItems.slice();
    const unmatched = groupSetChildren(children);
    const pairs = [];
    [1, 2, 3].forEach((level) => {
      pending.slice().forEach((item) => {
        const idx = unmatched.findIndex((child) => setPartMatchLevel(item, child) === level);
        if (idx < 0) return;
        pairs.push({ item, child: unmatched[idx] });
        unmatched.splice(idx, 1);
        pending.splice(pending.indexOf(item), 1);
      });
    });
    pairs.sort((a, b) => expectedItems.indexOf(a.item) - expectedItems.indexOf(b.item));
    return { pairs, missing: pending, extra: unmatched };
  }

  function formatSetItems(items) {
    return items.map((item) => `${item.code}×${item.qty}`).join("・");
  }

  function describeSetChild(child) {
    if (child.makerCode) return child.name ? `${child.makerCode}（${child.name}）` : child.makerCode;
    return child.name || child.code;
  }

  // setData: { search: subpages.parseSetSearchPageの戻り値, entries: [親SKUごとのparseSetEntryPageの戻り値] }
  // （メイン画面で一度登録した後のセット商品だけ、content.js側で読み込んで渡してもらう）
  function checkSetComposition(setData, makerCode, addFinding, addOk) {
    const makerCodeText = String(makerCode || "").trim();
    const expectedItems = parseSetComposition(makerCodeText);
    if (!expectedItems.length) {
      addFinding(
        "set_maker_code_empty",
        "セット商品ですが、メーカー品番が空のため、セット構成の構成品が正しいか確認できません（構成品はメーカー品番を「+」で区切った品番で判断します）",
        "yellow",
        { targetKey: "メーカー品番" },
        "セット構成の確認不可"
      );
      return;
    }

    const search = setData.search;
    if (!search || !search.ok) {
      addFinding(
        "set_page_unavailable",
        `セット構成の画面を読み込めなかったため、構成品を確認できませんでした${search && search.error ? `（${search.error}）` : ""}。「セット構成の登録」から直接確認してください`,
        "yellow",
        SET_TARGET,
        "セット構成の確認不可"
      );
      return;
    }
    if (!search.groups.length) {
      addFinding(
        "set_not_registered",
        `セット構成が登録されていません。「セット構成の登録」から、メーカー品番「${makerCodeText}」の構成品（${formatSetItems(expectedItems)}）を登録してください`,
        "red",
        SET_TARGET,
        "セット構成"
      );
      return;
    }

    // 1つのセット商品にSKUが複数ある場合、セット構成はSKU（親SKU）ごとに登録されている
    const multi = search.groups.length > 1;
    search.groups.forEach((group, gi) => {
      const where = multi ? `（親SKU: ${group.parentSku}）` : "";
      const entry = setData.entries && setData.entries[gi];
      if (!entry || !entry.ok) {
        addFinding(
          `set_entry_unavailable_${gi}`,
          `セット構成の編集画面を読み込めなかったため、構成品を確認できませんでした${where}${entry && entry.error ? `（${entry.error}）` : ""}。「セット構成の登録」から直接確認してください`,
          "yellow",
          SET_TARGET,
          "セット構成の確認不可"
        );
        return;
      }

      const issues = countIssues(addFinding);
      if (!entry.children.length) {
        issues.report(
          `set_no_children_${gi}`,
          `セット構成に構成品が1つも登録されていません${where}。メーカー品番「${makerCodeText}」の構成品（${formatSetItems(expectedItems)}）を登録してください。${SET_SAVED_NOTE}`,
          "red",
          SET_TARGET,
          "セット構成"
        );
        return;
      }

      const { pairs, missing, extra } = compareSetComposition(expectedItems, entry.children);
      missing.forEach((item) => {
        issues.report(
          `set_missing_${gi}_${item.key}`,
          `メーカー品番「${makerCodeText}」に含まれる「${item.code}」（数量${item.qty}）が、セット構成に登録されていません${where}。${SET_SAVED_NOTE}`,
          "red",
          SET_TARGET,
          "セット構成"
        );
      });
      extra.forEach((child) => {
        issues.report(
          `set_extra_${gi}_${child.groupKey}`,
          `セット構成に登録されている「${describeSetChild(child)}」は、メーカー品番「${makerCodeText}」に含まれていない構成品です${where}。登録した商品が間違っていないか確認してください。${SET_SAVED_NOTE}`,
          "red",
          SET_TARGET,
          "セット構成"
        );
      });
      pairs.forEach(({ item, child }) => {
        const label = child.makerCode || item.code;
        if (child.qtyInvalid || child.qty !== item.qty) {
          const actualQty = child.qtyInvalid ? "未入力（または数字以外）" : String(child.qty);
          issues.report(
            `set_qty_${gi}_${item.key}`,
            `セット構成の「${label}」の数量が${actualQty}になっています${where}。メーカー品番「${makerCodeText}」では数量${item.qty}です。${SET_SAVED_NOTE}`,
            "red",
            SET_TARGET,
            "セット構成"
          );
        }
        if (child.rows > 1) {
          issues.report(
            `set_duplicate_${gi}_${child.groupKey}`,
            `セット構成に「${label}」が${child.rows}行に分けて登録されています${where}。1行にまとめて、数量を${item.qty}にしてください`,
            "yellow",
            SET_TARGET,
            "セット構成の重複"
          );
        }
      });

      if (issues.count === 0) {
        const summary = pairs.map(({ item, child }) => `${child.makerCode || item.code}×${item.qty}`).join("・");
        addOk(`set_ok_${gi}`, `セット構成は正しく登録されています${where}（${summary}）`, SET_TARGET);
      }
    });
  }

  global.HinbanReferee = global.HinbanReferee || {};
  global.HinbanReferee.rules = {
    normalizeForCompare,
    normalizeText,
    valuesEqual,
    findManagementRow,
    findSiblingPartNumbers,
    findRepresentativeProductRow,
    findSetComponentRows,
    buildPartNumberContext,
    findOtherProductBySku,
    getRequiredTags,
    getTagCandidates,
    findAllTagCandidates,
    findVehicleTagField,
    buildTagSearchIndex,
    searchTagIndex,
    buildVehicleNameTokens,
    describeInstalledTags,
    parseItemTags,
    getVehicleTagStatus,
    findActualVehicleTags,
    findUrlsMatching,
    runChecks,
    runSubpageChecks,
    isSetProduct,
    findSetLikeEvidence,
    parseSetComposition,
    compareSetComposition,
    extractNameAttributes,
    analyzeHtml,
    parseAllowedHtmlHint,
    describeHtmlProblems,
    HTML_CHECK_KEYS: HTML_CHECK_TARGETS.map((t) => t.key),
  };
})(typeof window !== "undefined" ? window : globalThis);
