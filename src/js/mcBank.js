/**
 * HKDSE Biology MC Question Bank with cropped diagrams & per-option explanations.
 */
export const MC_QUESTIONS = [
  {
    id: '10250908',
    topic: 'Ch. 10 · 植物物質運輸',
    tag: 'Schematic diagram',
    directions: 'The following two questions refer to the diagram below, which shows the transverse section of the root of a dicotyledonous plant.',
    diagram: './assets/mc/q10250908_root_ts.png',
    question: 'Which of the following combinations correctly states the substances transported by tissues X and Y?',
    columns: ['X', 'Y'],
    options: {
      A: {
        cols: ['minerals', 'water and food'],
        text: 'X: minerals | Y: water and food',
        why: 'Incorrect — X is phloem (transports organic food, not minerals) and Y is xylem (transports water and minerals, not food).'
      },
      B: {
        cols: ['food and minerals', 'oxygen and water'],
        text: 'X: food and minerals | Y: oxygen and water',
        why: 'Incorrect — Minerals are transported by xylem (Y), not phloem (X), and xylem does not transport oxygen.'
      },
      C: {
        cols: ['food', 'water and minerals'],
        text: 'X: food | Y: water and minerals',
        why: 'Correct — X is phloem (located in the outer vascular cylinder, transports organic food/sucrose) and Y is xylem (central cross-shaped tissue, transports water and dissolved minerals).'
      },
      D: {
        cols: ['oxygen', 'food and minerals'],
        text: 'X: oxygen | Y: food and minerals',
        why: 'Incorrect — Phloem (X) transports organic food rather than oxygen, and xylem (Y) transports water and minerals rather than food.'
      }
    },
    answer: 'C'
  },
  {
    id: '10250912',
    topic: 'Ch. 10 · 植物物質運輸',
    tag: 'Schematic diagram',
    directions: 'Refer to the diagram below, which shows the transverse section of the root of a dicotyledonous plant.',
    diagram: './assets/mc/q10250908_root_ts.png',
    question: 'There is a structure missing in the above diagram. Which of the following describes its function?',
    options: {
      A: {
        text: 'It protects the tip of the root of the plant.',
        why: 'Incorrect — That is the function of the root cap at the very tip of a longitudinal root, not a structure on the transverse section of the maturation region.'
      },
      B: {
        text: 'It stores starch as food for the plant.',
        why: 'Incorrect — Starch storage is carried out by cortex cells, which are already drawn and labelled in the diagram.'
      },
      C: {
        text: 'It provides a large surface area for absorption of water.',
        why: 'Correct — Root hairs (outgrowths of epidermal cells) are missing from the epidermis; they provide a large surface area for absorbing water and minerals.'
      },
      D: {
        text: 'It allows the passage of water and minerals across the root of the plant.',
        why: 'Incorrect — Passage of water and minerals across the root occurs through the cortex, which is already shown in the diagram.'
      }
    },
    answer: 'C'
  },
  {
    id: '10250902',
    topic: 'Ch. 10 · 氣孔與氣體交換',
    tag: 'Photomicrograph · Basic concepts',
    directions: '',
    diagram: './assets/mc/q10250902_stoma.png',
    question: 'The photomicrograph below shows a stoma on the leaf of a plant in the daytime. The stoma at this state serves to allow',
    options: {
      A: {
        text: 'more oxygen to enter the leaf.',
        why: 'Incorrect — During daytime photosynthesis produces excess oxygen, so net oxygen movement is out of the leaf, not into it.'
      },
      B: {
        text: 'more carbon dioxide to enter the leaf.',
        why: 'Correct — The stoma is wide open in the daytime, allowing more carbon dioxide to diffuse into the leaf for photosynthesis.'
      },
      C: {
        text: 'more carbon dioxide to be removed from the leaf.',
        why: 'Incorrect — In the daytime photosynthesis exceeds respiration, so carbon dioxide is absorbed into the leaf rather than removed.'
      },
      D: {
        text: 'more water vapour to be retained in the leaf.',
        why: 'Incorrect — An open stoma increases transpiration and allows more water vapour to escape rather than be retained.'
      }
    },
    answer: 'B'
  },
  {
    id: '10250745',
    topic: 'Ch. 10 · 根部吸水與水勢',
    tag: 'High order thinking · Schematic diagram',
    directions: 'The diagram below shows the section of a young root.',
    diagram: './assets/mc/q10250745_young_root.png',
    question: 'For the root to absorb water effectively, the water potentials of the cells should be',
    options: {
      A: {
        text: 'P > Q > R.',
        why: 'Correct — Water moves inwards across the root by osmosis down a water potential gradient, from root hair cell P → outer cortex cell Q → inner cortex cell R → xylem.'
      },
      B: {
        text: 'P > R > Q.',
        why: 'Incorrect — If R had a higher water potential than Q, water would not move from Q to R by osmosis (it would move backwards from R to Q).'
      },
      C: {
        text: 'Q > P > R.',
        why: 'Incorrect — If cortex cell Q had a higher water potential than root hair cell P, water would move outwards from Q to P instead of into the root.'
      },
      D: {
        text: 'R > Q > P.',
        why: 'Incorrect — Reversing the water potential gradient would draw water out from R → Q → P into the soil instead of absorbing water.'
      }
    },
    answer: 'A'
  },
  {
    id: '10250177',
    topic: 'Ch. 10 · 蒸騰作用實驗分析',
    tag: 'Graph interpretation · High order thinking · Experiment',
    directions: 'The graph below shows the change in the mass of four leaves in a 5-day period. The leaves were picked from two different plants (X and Y). One of the leaves from each plant was smeared with vaseline on its upper surface, while the other was smeared with vaseline on its lower surface.',
    diagram: './assets/mc/q10250177_vaseline_graph.png',
    question: 'Which of the following is/are the conclusion(s) that can be drawn from the graph?\n(1) More water was lost from the upper surface of the leaf from X than from the upper surface of the leaf from Y.\n(2) More water was lost from the upper surface of the leaf from X than from its lower surface.\n(3) Leaf from Y has a thicker cuticle than leaf from X.',
    options: {
      A: {
        text: '(1) only',
        why: 'Correct — Vaseline blocks water loss on the smeared side. Comparing "lower surface smeared" curves (which measure upper-surface loss), X lost ~4.8 g vs Y ~0.1 g, so (1) is true. In X, "upper smeared" (lower-surface loss, ~9.5 g) > "lower smeared" (~4.8 g), so (2) is false. (3) cannot be concluded because lower water loss in Y could be due to smaller leaf area or fewer stomata.'
      },
      B: {
        text: '(2) only',
        why: 'Incorrect — Statement (2) is false: for leaf X, upper-surface water loss (lower surface smeared ≈ 4.8 g) is LESS than lower-surface water loss (upper surface smeared ≈ 9.5 g).'
      },
      C: {
        text: '(2) and (3) only',
        why: 'Incorrect — Both (2) and (3) are invalid: X lost less water from its upper surface than lower surface, and the graph gives no evidence about cuticle thickness (vs. leaf area or stomatal density).'
      },
      D: {
        text: '(1), (2) and (3)',
        why: 'Incorrect — While (1) is supported by the graph, (2) contradicts the data (~4.8 g < ~9.5 g) and (3) is an unsupported assumption.'
      }
    },
    answer: 'A'
  }
];
