export const BIO_DIAGRAMS = [
  {
    id: 'heart',
    title: '心臟結構 (Human Heart)',
    image: './assets/bio/heart.jpg',
    parts: [
      { id: 'aorta', name: '主動脈 (Aorta)', x: 48, y: 15, fn: '將含氧血從左心室輸送至全身各器官（除肺部外）。' },
      { id: 'pulmonary-artery', name: '肺動脈 (Pulmonary artery)', x: 56, y: 31, fn: '將缺氧血從右心室輸送至肺部進行氣體交換。' },
      { id: 'vena-cava', name: '上腔靜脈 (Superior vena cava)', x: 35, y: 27, fn: '將身體上半部的缺氧血送回右心房。' },
      { id: 'right-atrium', name: '右心房 (Right atrium)', x: 36, y: 47, fn: '接收來自上下腔靜脈的缺氧血，並泵入右心室。' },
      { id: 'left-atrium', name: '左心房 (Left atrium)', x: 64, y: 41, fn: '接收來自肺靜脈的含氧血，並泵入左心室。' },
      { id: 'tricuspid', name: '三尖瓣 (Tricuspid valve)', x: 40, y: 63, fn: '防止右心室收縮時血液倒流回右心房。' },
      { id: 'bicuspid', name: '二尖瓣 (Bicuspid / Mitral valve)', x: 62, y: 55, fn: '防止左心室收縮時血液倒流回左心房。' },
      { id: 'right-ventricle', name: '右心室 (Right ventricle)', x: 46, y: 74, fn: '將缺氧血泵入肺動脈送往肺部。' },
      { id: 'left-ventricle', name: '左心室 (Left ventricle)', x: 65, y: 70, fn: '肌肉壁最厚，產生高血壓將含氧血泵入主動脈送往全身。' },
      { id: 'semilunar', name: '半月瓣 (Semilunar valve)', x: 46, y: 52, fn: '防止動脈中的血液在心室舒張時倒流回心室。' }
    ]
  },
  {
    id: 'nephron',
    title: '腎元結構 (Nephron)',
    image: './assets/bio/nephron.jpg',
    parts: [
      { id: 'glomerulus', name: '腎小球 (Glomerulus)', x: 22, y: 24, fn: '微血管球，透過高血壓進行超濾作用 (Ultrafiltration)，濾出小分子物質。' },
      { id: 'bowman', name: '鮑氏囊 (Bowman\'s capsule)', x: 16, y: 34, fn: '包圍腎小球，收集超濾作用產生的腎小球濾液。' },
      { id: 'pct', name: '近曲小管 (Proximal convoluted tubule)', x: 42, y: 31, fn: '透過主動運輸與擴散，重吸收全部葡萄糖、胺基酸及大部分水與無機鹽。' },
      { id: 'henle', name: '亨利氏套 (Loop of Henle)', x: 52, y: 72, fn: '在腎髓質建立高滲透壓梯度，協助濃縮尿液及重吸收水分。' },
      { id: 'dct', name: '遠曲小管 (Distal convoluted tubule)', x: 69, y: 29, fn: '受抗利尿激素 (ADH) 等調節，微調水與離子的重吸收及分泌廢物。' },
      { id: 'collecting-duct', name: '集尿管 (Collecting duct)', x: 82, y: 45, fn: '收集多個腎元的尿液，並在 ADH 影響下決定最終排出的水分多寡。' }
    ]
  },
  {
    id: 'leaf',
    title: '葉片橫切面 (Leaf Cross-section)',
    image: './assets/bio/leaf.jpg',
    parts: [
      { id: 'cuticle', name: '角質層 (Cuticle)', x: 28, y: 14, fn: '蠟質防水層，減少葉片表面水分蒸散。' },
      { id: 'upper-epidermis', name: '上表皮 (Upper epidermis)', x: 50, y: 19, fn: '透明無葉綠體，保護內部組織並讓光線穿透至柵狀葉肉。' },
      { id: 'palisade', name: '柵狀葉肉 (Palisade mesophyll)', x: 30, y: 33, fn: '細胞排列緊密且含大量葉綠體，是進行光合作用的主要場所。' },
      { id: 'spongy', name: '海綿葉肉 (Spongy mesophyll)', x: 22, y: 58, fn: '細胞排列疏鬆具大量氣室，利於二氧化碳與氧氣在葉內擴散。' },
      { id: 'xylem', name: '木質部 (Xylem)', x: 50, y: 51, fn: '輸送水分和無機鹽至葉肉細胞，並提供機械支持。' },
      { id: 'phloem', name: '韌皮部 (Phloem)', x: 50, y: 63, fn: '將光合作用產生的有機養分（蔗糖）運往植物其他部位。' },
      { id: 'guard-cell', name: '保衛細胞與氣孔 (Guard cells & Stoma)', x: 31, y: 84, fn: '控制氣孔開合，調節氣體交換（CO₂ 進入、O₂ 排出）及蒸騰作用。' }
    ]
  }
];
