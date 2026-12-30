/** The looks of the townspeople in scene/assets/people: the example figures the maker was approved with. */
import type { Look } from './look';

export const EXAMPLES: Record<string, Look> = {
  kai: { masc:true,skin:'#dca273',hair:'Messy',hairColor:'#3d2a24',eyeColor:'#5b8a4a',top:'Two-colour jacket',topColor:'#2f7d72',topColor2:'#f3efe6',bottom:'Rolled jeans',bottomColor:'#34478c',shoes:'Trainers',shoeColor:'#ee8247' },
  amara: { skin:'#653a26',body:'Medium, round',hair:'Two puffs',hairColor:'#211d27',eyes:'Lashes',eyeColor:'#4a3428',top:'Dungarees',topColor:'#f2c14e',bottomColor:'#4f8fd8',shoes:'Boots',shoeColor:'#d8473f',extras:['Earrings'] },
  yusuf: { masc:true,skin:'#a86a3d',face:'Square',body:'Tall, broad',hair:'Buzz cut',hairColor:'#211d27',eyes:'Calm',top:'Long coat',topColor:'#5b2f3a',topColor2:'#d9bd94',bottomColor:'#2f3144',shoes:'Boots',extras:['Short beard'] },
  hana: { skin:'#fbe3d2',body:'Short, slim',hair:'Bob',hairColor:'#211d27',eyeColor:'#8a5f34',top:'Kimono',topColor:'#ec8fb1',topColor2:'#f3efe6',shoes:'Sandals',shoeColor:'#8a5a3c',hat:'Flower',hatColor:'#f3efe6' },
  leila: { skin:'#c68750',eyes:'Lashes',eyeColor:'#5b8a4a',hat:'Headscarf',hatColor:'#8a62c0',top:'Jumper',topColor:'#f3efe6',bottom:'Long skirt',bottomColor:'#2f7d72',shoes:'Boots' },
  greta: { skin:'#f6d0b1',face:'Round, older',body:'Short, round',hair:'Top bun',hairColor:'#e6e9f2',eyes:'Calm',eyeColor:'#4f8fd8',top:'Summer dress',topColor:'#6fae58',extras:['Round glasses','Apron'],extraColor:'#f3efe6',shoes:'Shoes' },
  moe: { masc:true,skin:'#87502e',hair:'Locs',hairColor:'#3d2a24',eyes:'Calm',top:'Hoodie',topColor:'#ee8247',bottom:'Shorts',bottomColor:'#2f3144',shoes:'Trainers',shoeColor:'#f2c14e',extras:['Dark glasses'],body:'Tall, slim' },
  finn: { masc:true,skin:'#fbe3d2',hair:'Curly top',hairColor:'#e4703c',eyeColor:'#4f8fd8',top:'Striped shirt',topColor:'#34478c',topColor2:'#f3efe6',bottom:'Cropped',bottomColor:'#d9bd94',shoes:'Sandals',extras:['Freckles'],body:'Short, slim' },
  vera: { skin:'#eebd94',hair:'Long, straight',hairColor:'#8a63c8',eyes:'Sharp',eyeColor:'#9a5ac0',top:'Vest top',topColor:'#2f3144',bottom:'Wide trousers',bottomColor:'#5b2f3a',shoes:'Boots',hat:'Beret',hatColor:'#d8473f' },
  otto: { masc:true,skin:'#f6d0b1',face:'Round, older',body:'Medium, round',hair:'None',hairColor:'#e6e9f2',eyes:'Small',top:'Checked shirt',topColor:'#d8473f',topColor2:'#5b2f3a',bottomColor:'#6d7488',shoes:'Boots',extras:['Long beard'] },
  noor: { skin:'#a86a3d',hair:'Side braid',hairColor:'#211d27',eyes:'Big',eyeColor:'#8a5f34',top:'Tunic',topColor:'#2f7d72',topColor2:'#d9bd94',bottomColor:'#8a5a3c',shoes:'Tall boots',shoeColor:'#5b2f3a',extras:['Cape'],extraColor:'#ee8247' },
  jude: { masc:true,skin:'#eebd94',hair:'Undercut',hairColor:'#3aa3a0',eyes:'Sharp',top:'Jacket',topColor:'#2f3144',topColor2:'#f3efe6',bottomColor:'#6d7488',shoes:'Boots',shoeColor:'#2f3144',extras:['Plaster'] },
  ines: { skin:'#dca273',hair:'Long, wavy',hairColor:'#5e3d2a',eyes:'Lashes',top:'Laced dress',topColor:'#5b2f3a',topColor2:'#f3efe6',shoes:'Tall boots',hat:'Straw hat',hatColor:'#e3b45e',hatColor2:'#d8473f' },
  theo: { masc:true,skin:'#4c2c20',face:'Lean',hair:'Cornrows',hairColor:'#211d27',eyes:'Big',top:'Suit',topColor:'#34478c',topColor2:'#f3efe6',bottomColor:'#34478c',shoes:'Shoes',extras:['Bow tie'],body:'Tall, slim' },
  mika: { skin:'#f6d0b1',hair:'Pigtails',hairColor:'#f08cae',eyeColor:'#3aa3a0',top:'Blazer and skirt',topColor:'#f3efe6',topColor2:'#f3efe6',bottomColor:'#4f8fd8',shoes:'Trainers',shoeColor:'#ec8fb1',hat:'Headphones',hatColor:'#34478c' },
  pavel: { masc:true,skin:'#fbe3d2',face:'Square',body:'Medium, broad',hair:'Swept back',hairColor:'#e3b45e',eyes:'Small',eyeColor:'#4f8fd8',top:'Waistcoat',topColor:'#8a5a3c',topColor2:'#f3efe6',bottomColor:'#2f3144',shoes:'Boots',extras:['Moustache'],hat:'Bowler',hatColor:'#5b2f3a' },
  suri: { skin:'#87502e',body:'Short, broad',hair:'High puff',hairColor:'#3d2a24',eyes:'Wide',top:'T-shirt',topColor:'#8a62c0',bottom:'Shorts',bottomColor:'#f2c14e',shoes:'Trainers',shoeColor:'#d8473f',extras:['Hearing aid'] },
  elio: { masc:true,skin:'#dca273',hair:'Curtains',hairColor:'#b9783c',eyeColor:'#5b8a4a',top:'Collar shirt',topColor:'#f3efe6',topColor2:'#6fae58',bottom:'Rolled jeans',bottomColor:'#6d7488',shoes:'Shoes',hat:'Bucket hat',hatColor:'#6fae58',extras:['Square glasses'] },
  wren: { skin:'#eebd94',hair:'Half up',hairColor:'#b8442e',eyes:'Calm',eyeColor:'#5b8a4a',top:'Robe',topColor:'#34478c',trim:'#f2c14e',shoes:'Boots',extras:['Elf ears'] },
  dag: { masc:true,skin:'#fbe3d2',face:'Lean',body:'Tall, broad',hair:'Mohawk',hairColor:'#5fa552',eyes:'Sharp',top:'Armour',topColor:'#6d7488',topColor2:'#d8473f',bottomColor:'#2f3144',shoes:'Tall boots',shoeColor:'#2f3144' },
  kit: { skin:'#eebd94',hair:'Wolf cut',hairColor:'#e4703c',eyeColor:'#8a5f34',top:'Hoodie',topColor:'#a9d3ee',bottomColor:'#34478c',shoes:'Boots',extras:['Fox ears and tail','Scarf'],extraColor:'#d8473f' },
  blue: { skin:'#a9c4ee',hair:'Long, combed back',hairColor:'#e6e9f2',eyes:'Glowing',eyeColor:'#f2c14e',top:'Robe',topColor:'#8a62c0',trim:'#f2c14e',extras:['Small horns'] },
  bea: { skin:'#f6d0b1',body:'Medium, broad',hair:'Shoulder length',hairColor:'#f2dfa8',eyeColor:'#4f8fd8',top:'Jumper',topColor:'#d8473f',bottom:'Skirt',bottomColor:'#5b2f3a',shoes:'Tall boots',shoeColor:'#8a5a3c',hat:'Beanie',hatColor:'#f2c14e',hatColor2:'#f3efe6' },
  rafi: { masc:true,skin:'#c68750',hair:'Afro',hairColor:'#5e3d2a',eyes:'Big',eyeColor:'#8a5f34',top:'Vest top',topColor:'#6fae58',bottom:'Wide trousers',bottomColor:'#d9bd94',shoes:'Sandals',shoeColor:'#5b2f3a',extras:['Necklace'] },
};
