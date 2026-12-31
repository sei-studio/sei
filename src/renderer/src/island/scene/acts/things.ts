/**
 * The things of what companions do (T845): a cup, a book, a kite. Small pictures in the figures' own pixel size, drawn here as rows of
 * letters; what the kit already has comes from kit.json (dev/kit.ts). Only the colours are written down: the line round a thing is made
 * from the colour it lies on, as with the figures, so it is never black. Pure, nothing is loaded.
 */
import kit from './kit.json';

/** Colours by letter. `*`, `~`, `'` and `!` get no line round them: light, steam, drops and string. */
const PAINT: Record<string, string> = {
  W: '#f6f4ee', w: '#cdd3de', s: '#99a3b4', S: '#687187', k: '#434a61', b: '#cf9a63', B: '#a4714a', D: '#744d3a', y: '#f2d272', Y: '#dba546', o: '#e58d4c', r: '#d95f55', R: '#a9444a',
  p: '#f0adbd', P: '#cc7ba0', v: '#ab93d6', V: '#7a63ae', u: '#98c9ea', U: '#5b93cf', N: '#3f5795', t: '#74c4b6', l: '#aed47c', G: '#74ae5c', E: '#47835a', c: '#f3e4c2', C: '#dcc497', n: '#ebc48d', m: '#cb8e54', h: '#80523d',
  '*': '#fbf0b8', '~': '#f4f6f8', "'": '#8fc6ee', '!': '#a8703f',
};
const BARE = "*~'!";

export interface Thing {
  /** One or more pictures of the same size, shown in turn. */
  rows: readonly (readonly string[])[];
  /** Pictures a second. */
  fps?: number;
  /** Where its bottom middle comes, from the hand, the lap or the ground: to the front, and down. */
  dx?: number;
  dy?: number;
  /** Lies flat: no shadow of its own. */
  flat?: boolean;
  /** Width of its shadow in pixels, for things on the ground. Missing: its own width. */
  shade?: number;
  /** No line round it at all: light. */
  soft?: boolean;
  /** Is put down beside them when both hands are needed for something else. */
  big?: boolean;
}
const one = (rows: string[], x: Omit<Thing, 'rows'> = {}): Thing => ({ rows: [rows], ...x });
const many = (fps: number, rows: string[][], x: Omit<Thing, 'rows'> = {}): Thing => ({ rows, fps, ...x });

/** The name in the list of activities, with `hand:`, `lap:`, `side:`, `ground:` or `air:` before it only where one name means two pictures. */
export const THINGS: Record<string, Thing> = {
  // ── to eat and drink
  'apple': one(['..E..', '.rGr.', 'rprrr', 'rrrrR', '.rRR.']),
  'ice cream': one(['.ppp.', 'pWppp', 'ppppP', 'nnmnm', '.nnm.', '..m..'], { dy: 2 }),
  'warm bun': one(['~..~..', '.~..~.', '.nnnn.', 'ncnnnm', 'nnnnmm', '.mmmm.']),
  'cookie': one(['.nnn.', 'nhnnm', 'nnnhm', '.hmm.']),
  'sandwich': one(['...c....', '..cGc...', '.cGrGc..', 'cGrGrGc.', 'nnnnnnnn']),
  'rice ball': one(['..WW..', '.WWWW.', 'WWkkWw', 'WWkkww']),
  'bowl of noodles': one(['..~..~..', '...~..~.', '.ynynyn.', 'ynGnynyn', 'rrrrrrrr', '.rRRRRr.', '..RRRR..']),
  'slice of pie': one(['...nnn', '.nnrPm', 'nrPrrm', 'mmmmmm']),
  'pie': one(['..nmnmn..', '.nrnrnrm.', 'nmnmnmnmn', 'wwwwwwwww', '.sssssss.']),
  'bowl of berries': one(['..rPrV..', 'rVrPrVrP', 'UuUUUUUU', '.UUUUUN.', '..NNNN..']),
  'loaf of bread': one(['..nnnnnn..', '.ncnncnnm.', 'nnncnncnmm', 'nnnnnnnnmm', '.mmmmmmmm.']),
  'cup of tea': many(1.5, [['.~...', '..~..', 'hhhh.', 'WUWWw', 'WWWWw', '.WWw.'], ['..~..', '.~...', 'hhhh.', 'WUWWw', 'WWWWw', '.WWw.']]),
  'mug of cocoa': many(1.5, [['..~..', '.~...', 'WhWh..', 'rrrrR.', 'rrrrRR', 'rrrrR.'], ['.~...', '..~..', 'WhWh..', 'rrrrR.', 'rrrrRR', 'rrrrR.']]),
  'marshmallow on a stick': one(['.........WWW', '.........WWw', '.......bbWww', '.....bb.....', '...bb.......', '.bb.........', 'B...........'], { dx: 7, dy: 0 }),
  // ── to read and write
  'book': one(['.WWWW.WWWW.', 'WwwwWBWwwwW', 'WWWWWBWWWWW', 'WwwwWBWwwwW', 'UUUUUBUUUUU'], { dy: 1 }),
  'thick old book': one(['.cccc.cccc.', 'cCCCcDcCCCc', 'cccccDccccc', 'cCCCcDcCCCc', 'CCCCCDCCCCC', 'RRRRRDRRRRR'], { dy: 1 }),
  'comic': one(['.rrWu.yyWG.', 'rrrWuByyWGG', 'WWWWWBWWWWW', 'uuWyyBGGWrr', 'uuWyyBGGWrr'], { dy: 1 }),
  'side:book': one(['UUUU', 'UyyU', 'UUUU', 'UUUU', 'WWWW'], { dy: 4 }),
  'map': one(['cc.cccc.ccc', 'cGcccccUUcc', 'cGGcrcrcUUc', 'ccccrcccrcc', 'cUUccccccrc', 'C.CCCC.CCCC'], { dy: 1 }),
  'old map': one(['nnnn.nnnnn', 'nGGnnnUUUn', 'nnGnrnrnUn', 'nnnrnnnrnn', 'mUUnnnnRnn', '.mmmm.mmmm'], { dy: 1 }),
  'star map': one(['NN.NNNN.NNN', 'NyNNNWNNNyN', 'NNNyNNNyNNN', 'NNNNNNNNWNN', 'NWNNyNNNNNN', 'N.NNNN.NNNN'], { dy: 1 }),
  'notebook': one(['........y.', 'WWWWWW.y..', 'WsssWWy...', 'WWWWoWW...', 'WssWWWW...', 'rrrrrrr...'], { dx: 1, dy: 1 }),
  'sketchbook': one(['kwkwkwkwk.', 'WWWWWWWWWy', 'WWGWWUUWy.', 'WGGGWUUoW.', 'WWBWWWWWW.', 'WWWWWWWWW.'], { dy: 1 }),
  // ── made by hand
  'scarf': one(['s.......s', '.s.....s.', '..rrrrr..', '..WWWWW..', '..rrrrr..', '..WWWWW..', '..rrrrr..', '..r.r.r..'], { dy: 5 }),
  'hat': one(['s.......s', '.s.WW..s.', '..tttt...', '.tttttt..', '.WWWWWW..'], { dy: 2 }),
  'pair of socks': one(['s........s', '.s......s.', '.WWW.WWW..', '.GGG.GGG..', '.GGG.GGG..', 'GGGGGGGG..'], { dy: 3 }),
  'hand:wool': one(['..rrr..', '.rPrrP.', 'rrrPrrR', 'rPrrPrR', '.rPrrR.', '..RRR..'], { dy: 1 }),
  'ball of wool': one(['..rrr..', '.rPrrP.', 'rrrPrrR', 'rPrrPrR', '.rPrrR.r', '..RRR.rr'], { shade: 8 }),
  'wooden bird': one(['.bbb....', 'obkbb...', '.bbbbbBB', '..bBBBb.', '...BB...']),
  'wooden boat': one(['...b....', '...bcc..', '...bccc.', 'BBBBBBBB', '.BBBBBB.']),
  'wooden fox': one(['b.b.....', 'bbb...bb', 'kbbBBBbb', '.bBBBBb.', '..b..b..']),
  'necklace of shells': one(['!.........!', '!.........!', '.p.......v.', '..!.....!..', '..W.....W..', '...!...!...', '....p.v....', '.....W.....'], { dy: 5 }),
  'bracelet of beads': one(['..rUy..', 'G.....r', 'y.....U', '..UrG..'], { dy: 2 }),
  'flower crown': one(['...pWG.vW..', '.G.......GG', 'pW.......yW', '.GG.....GG.', '...vWGpW...'], { dy: 2 }),
  'fishing net': one(['C.C.C.C.C.C', '.C.C.C.C.C.', 'C.C.C.C.C.C', '.C.C.C.C.C.', 'C.C.C.C.C.C', '.o...o...o.'], { dy: 4 }),
  'painted stone': one(['..sss..', '.syrys.', 'ssryrss', '.ssSSS.']),
  'paper crane': one(['.......W.', '......WW.', 'W....WWw.', 'oWW.WWWw.', '..WWWWwwW', '...WWwwW.', '....Ww...']),
  'paper boat': one(['....W....', '...WWw...', 'W..WWw..w', 'WWWWWwwww', '.WWWWwww.']),
  'paper star': one(['...y...', '...y...', 'yyyyyyy', '.yyYyy.', '.yy.yy.']),
  // ── tools and gadgets
  'clock': one(['..YYY..', '.YWkWY.', 'YWWkWWY', 'YWWkkWY', '.YWWWY.', '..YYY..']),
  'broken radio': one(['s......r.', '.s....y..', 'BBBBBBBB', 'BkkBcccB', 'BkkBUUUB', 'BBBBBBBB']),
  'toy robot': one(['...y...', '.sssss.', '.sNsNs.', '.sssss.', 'swrrrws', '.wwwww.', '.S...S.']),
  'handheld game': one(['VVVVVVVVV', 'VrVlllVyV', 'VVVlGlVVV', 'VrVlllVyV', 'VVVVVVVVV']),
  'camera': one(['..kkk....', 'kkkkkkkrk', 'ssswwwsss', 'sswuUwwss', 'sswUNwwss', 'kkkwwwkkk'], { dy: -1 }),
  'compass': one(['..Y..', '.YYY.', 'YWrWY', 'YWWUY', '.YYY.']),
  'old key': one(['.YY.....', 'Y..YYYYY', 'Y..Y.Y.Y', '.YY.....'], { dx: 1 }),
  'magnifying glass': one(['.SSS..', 'SuuWS.', 'SuuuS.', 'SuuuS.', '.SSS..', '...B..', '...B..'], { dy: 2 }),
  'torch lamp': one(['..........**', '.......*****', 'kkkSy*******', 'kkkSy*******', '.......*****', '..........**'], { dx: 7, dy: 2 }),
  'yo-yo': many(3, [['W', 'W', 'ooo', 'oro', 'ooo', '.', '.', '.', '.', '.', '.'], ['W', 'W', 'W', 'W', 'W', 'ooo', 'oro', 'ooo', '.', '.', '.'], ['W', 'W', 'W', 'W', 'W', 'W', 'W', 'W', 'ooo', 'oro', 'ooo'], ['W', 'W', 'W', 'W', 'W', 'ooo', 'oro', 'ooo', '.', '.', '.']].map((f) => f.map((r) => r.padStart(2, '.'))), { dy: 12 }),
  'pinwheel': many(4, [['rr...yy', 'rrr.yy.', '.rrWy..', '..WkW..', '..GWUU.', '.GG.UUU', 'GG...UU', '...b...', '...b...'], ['..rrr..', '..rrryy', '....yyy', 'GG.k.yy', 'GGG....', 'GGUUU..', '..UUU..', '...b...', '...b...']], { dy: 1 }),
  'oil can': one(['........s', '..s....s.', '.rrr..s..', '.rrrrs...', 'rrrrr....', 'rrrrR....'], { dx: 1 }),
  'ruler': one(['yyyyyyyyyyyy', 'ykyyykyyykyy'], { dx: 2, dy: 0 }),
  'spoon': one(['bb......', '.bb.....', '..bb....', '...bb...', '....bb..', '.....bbb', '......bb'], { dx: 3, dy: 6 }),
  'brush': one(['....rr', '...rrr', '...ss.', '..b...', '.b....', 'b.....'], { dx: 2, dy: 1 }),
  'fur brush': one(['BBBBBBBB', 'wwwwwwww', 'w.w.w.w.'], { dx: 1 }),
  'lamp': one(['...s...', '..s.s..', '.BBBBB.', '.y*W*y.', '.yW*Wy.', '.y***y.', '.BBBBB.'], { dy: 1 }),
  'seeds': one(['..C.C..', '..CcC..', '.CcccC.', 'CccyccC', 'CyccccC', '.CCCCC.']),
  'crumbs': one(['.nnnn', 'nccnm', 'nnnmm', '.mm..']),
  // ── carried with both hands
  'firewood': one(['..BBBBBBBB.', '.cBbBBBBbBn', 'BBBBBBBBBnc', 'cBBbBBBbBcn', 'nBBBBBBBBBn', 'nBbBBBbBBB.'], { dy: 1, big: true }),
  'wooden box': one(['bbbbbbbbbb', 'bccccccccb', 'BBBBBBBBBB', 'BbbBbbbBbB', 'BBBBBBBBBB', 'DDDDDDDDDD'], { dy: 1, big: true }),
  'lantern': one(['...s...', '..s.s..', '.BBBBB.', '.y*W*y.', '.yW*Wy.', '.y*W*y.', '.BBBBB.', '..BBB..'], { dy: 4, big: true }),
  'pot of flowers': one(['.p..y..v.', 'ppGyyGvvv', '.pGGyGGv.', '..GGGGG..', '.mmmmmmm.', '..mBBBm..', '..mBBBm..'], { dy: 1, big: true }),
  'stack of books': one(['.UUUUUUUU.', '.UWWWWWWW.', 'rrrrrrrrr.', 'rWWWWWWWW.', '.GGGGGGGGG', '.GWWWWWWWW', 'YYYYYYYYY.', 'YWWWWWWWW.'], { dy: 1, big: true }),
  'laundry basket': one(['...WWWuuu...', '.WWWwWuuuPP.', 'WWWwWWuuPPPP', 'nmnmnmnmnmnm', 'mnmnmnmnmnmn', '.mnmnmnmnmn.', '.nmnmnmnmnm.'], { dy: 1, big: true }),
  'long plank': one(['ccccccccccccccccccccccccc', 'bbbbBbbbbbbbbBbbbbbbBbbbb', 'BBBBBBBBBBBBBBBBBBBBBBBBB'], { dy: 0, big: true }),
  'shell': one(['..ppp..', '.pWpWp.', 'pWpWpWp', 'PpPpPpP', '..PPP..']),
  'shiny stone': one(['~..t..~', '..tWt..', '.tWttE.', '.tttEE.', '..EEE..', '~......']),
  'feather': one(['.....UU', '...UUuU', '..UuuU.', '.UuuU..', '.WUU...', 'W......'], { dx: 1 }),
  'pine cone': one(['..B..', '.bBb.', 'BbBbB', 'bBbBb', 'BbBbB', '.bBb.']),
  'bucket of water': one(['..S....S..', '.S......S.', 'WuuuuuuuuW', 'sWuuuuuWss', 'swssssssSs', 'swssssssSs', '.kkkkkkkk.', '.swsssSSs.', '..ssssSS..'], { dy: 5, big: true }),
  // ── put to the mouth, or long
  'flute': one(['mm', 'mm', 'hm', 'mm', 'hm', 'mm', 'hm', 'mm', 'mm', 'yy'], { dy: 3 }),
  'staff': one(['.t.', 'tWt', '.t.', 'Y.Y', ...Array<string>(27).fill('.B.')], { dx: 1, dy: 15 }),
  'walking stick': one(['BBB', 'B.B', '..B', ...Array<string>(15).fill('..B')], { dx: 0, dy: 15 }),
  'fishing rod': many(1, [0, 1].map((f) => ['..........BB~', '........BB..~', '......BB....~', '....BB......~', '..BB........~', 'BB..........~', ...Array<string>(9 + f).fill('............~'), '...........rrr', '...........WWW', ...Array<string>(1 - f).fill('.')]), { dx: 8, dy: 12 }),
  // ── beside them
  'cart': one(['....................bbbb', '......................b.', '......................b.', '.....................b..', '.....................b..', '.....................b..', '.....................b..', '....................bb..', '....................b...', '....................b...', '...................bb...', '...................b....', 'bcccccccccccccb...bb....', 'bBBBBBBBBBBBBBb..bb.....', 'bBbbbbbbbbbbbBbbbbb.....', 'bBBBBBBBBBBBBBb.........', '.bbbbbbbbbbbbb..........', '..kkk.....kkk...........', '.kSwSk...kSwSk..........', '.kwSwk...kwSwk..........', '..kkk.....kkk...........'], { shade: 18 }),
  'chalk squares': one(['~~~~~~~.......~~~~~~~', '~.....~~~~~~~~~.....~', '~.....~.......~.....~', '~.....~.......~.....~', '~.....~.......~.....~', '~.....~~~~~~~~~.....~', '~~~~~~~.......~~~~~~~'], { flat: true }),
  'chess board': one(['...k.......W...', '..kkk.W.k..W...', '...k..W.k.WWW..', '.hWhWhWhWhWhWh.', '.WhWhWhWhWhWhW.', 'hWhWhWhWhWhWhWh', 'BBBBBBBBBBBBBBB', '.DD.........DD.'], { shade: 15 }),
  'picnic basket': one(['......BBBBB..............', '.....B.....B.............', '....nmnmnmnmn.....r......', '....mmmmmmmmm....rrr.ccc.', '....nmnmnmnmn.....r.ccccc', '..rWnmnmnmnmnWrWrWrWrWr..', '.rWrWnmnmnmnWrWrWrWrWrWr.', 'rWrWrWrWrWrWrWrWrWrWrWrWr', 'WrWrWrWrWrWrWrWrWrWrWrWrW'], { flat: true }),
  'small battery': many(1, [['..ss....ss..', '.GGGGGGGGGG.', '.GGGyyyGGGG.', '.GGyyyGGGGG.', '.GGGGyyGGGG.', '.kkkkkkkkkk.'], ['..ss....ss..', '.GGGGGGGGGG.', '.GGG*yyGGGG.', '.GG*y*GGGGG.', '.GGGG*yGGGG.', '.kkkkkkkkkk.']]),
  'small radio': many(2, [['.........s..', '........s...', '...~...s....', 'rrrrrrrrrrr.', 'rkkkrccccrr.', 'rkSkrrrrrrr.', 'rkkkryrYryr.', 'RRRRRRRRRRR.'], ['.~.......s..', '~~......s...', '.......s..~.', 'rrrrrrrrrrr.', 'rkkkrccccrr.', 'rkSkrrrrrrr.', 'rkkkryrYryr.', 'RRRRRRRRRRR.']]),
  'jigsaw puzzle': one(['..uuuuuGGGG....', '.uuuUuuGGGGG.r.', '.uuuuuuG..GG.rr', 'yyyuuyy...GG...', 'yyyyyyyoooooo..', '.yyYyyyooroo..G', '..yyyyyoooo..GG'], { flat: true }),
  'shells': one(['...pp...........', '..pWpp....cc....', '..PpPp...cWcc...', '....uu...CcC.vv.', '.oo.uUu.....vWvv', 'oooo.........VV.'], { flat: true }),
  'smooth stones': one(['....sss.........', '..sswwss...bb...', '...sSSs..bccbb..', '.kk....u..bbb...', 'kSSk..uuu....ww.', '.kk...UUU...wWww'], { flat: true }),
  'old coins': one(['.......YYY......', '......YyyY......', '..YY..YYYY..YY..', '.YyyY.YyyY.YyyY.', '.YYYY.YYYY.YYYY.', '..YY...YY...YY..'], { flat: true }),
  'pieces of ore': one(['....sss.........', '..sSyyss...SSS..', '.ssyYsSs..StuSS.', '.sSSssS...SSutS.', '...SSS.oo..SSS..', '......ossS......'], { flat: true }),
  'bowl of potatoes': one(['...nnn.nn....', '..ncnnmnnnm..', '.nnmnnncnmnn.', 'wwwwwwwwwwwww', '.sssssssssss.', '..sssssssss..'], {}),
  'pot of soup': many(2, [['....~..~......', '...~..~...~...', '.....~...~....', 'SSSSSSSSSSSSSS', '.SoooyoooGooS.', 'kSSSSSSSSSSSSk', '.kkkkkkkkkkkk.', '.kkkkkkkkkkkk.', '..kkkkkkkkkk..', '..k........k..'], ['...~...~......', '....~.~..~....', '...~...~..~...', 'SSSSSSSSSSSSSS', '.SooGooooyooS.', 'kSSSSSSSSSSSSk', '.kkkkkkkkkkkk.', '.kkkkkkkkkkkk.', '..kkkkkkkkkk..', '..k........k..']]),
  'plank': one(['cccccccccccccccccccc', 'bbbBbbbbbbBbbbbbbBbb', 'BBBBBBBBBBBBBBBBBBBB', '..DD............DD..', '.DDDD..........DDDD.', '.D..D..........D..D.'], {}),
  'tower of cards': one(['.....W......', '....W.w.....', '....W.w.....', '..rrrrrrr...', '..W.wW.w....', '..W.wW.w....', '.uuuuuuuuuu.', '.W.wW.wW.w..', '.W.wW.wW.w..', 'W..wW.wW..w.'], { shade: 10 }),
  'easel': one(['......B......', '.WWWWWWWWWWW.', '.WuuuuuuuuuW.', '.WuuuuuyyuuW.', '.WuuGuuyyuuW.', '.WuGGGuuuuuW.', '.WGGGGGGGllW.', '.WlllllllllW.', '.WWWWWWWWWWW.', '.BBBBBBBBBBB.', '...B..B..B...', '...B..B..B...', '..B...B...B..', '..B...B...B..', '.B....B....B.', '.B.........B.'], { shade: 14 }),
  'two birds': many(1.5, [['..UU...........', '.UUkUo.........', '.UUUU......pp..', 'UUUuuU...opkpp.', '.UUuu......ppp.', '..o.o.....WpppP', '...........o.o.'], ['...............', '...............', '..UUU......pp..', '.UUUUUU..opkpp.', '.UUuUUkU...ppp.', '..o.o..o..WpppP', '...........o.o.'], ['..UU...........', '.UUkUo.........', '.UUUU..........', 'UUUuuU......pp.', '.UUuu.....ppppp', '..o.o...pkppppP', '.......o...o.o.']], { shade: 14 }),
  'frog': many(1, [['.........', '..G...G..', '.GkG.GkG.', '.GGGGGGG.', 'GGlllllGG', 'GG.GGG.GG'], ['..G...G..', '.GkG.GkG.', '.GGGGGGG.', '.GlllllG.', '.GGGGGGG.', 'GG.....GG']], { shade: 9 }),
  'puddle': one(['....uuuuuuuu....', '..uuuWWuuuuuuu..', 'uuuuuuuuuuWWuuuu', '.UuuuuuuuuuuuuU.', '...UUUUUUUUUU...'], { flat: true }),
  // ── in the air; the hand is at the bottom middle
  'moth': many(6, [['cc.cc', 'cCkCc', '.ckc.', '.....'], ['.....', '.ckc.', 'cCkCc', 'c...c']]),
  'butterfly': many(5, [['oo...oo', 'oyo.oyo', 'oookooo', '.ookoo.', '.o.k.o.'], ['..o.o..', '..oko..', '..oko..', '..oko..', '..oko..']]),
  'fireflies': many(1.6, [[[3, 4], [20, 1], [26, 12], [8, 17], [1, 24], [23, 25]], [[4, 3], [19, 2], [27, 13], [2, 23], [24, 24], [13, 20]], [[5, 4], [25, 12], [9, 16], [1, 23], [22, 26], [14, 21]]].map((dots) => Array.from({ length: 28 }, (_, y) => Array.from({ length: 30 }, (_, x) => (dots.some(([a, b]) => (x === a || x === a + 1) && (y === b || y === b + 1)) ? '*' : dots.some(([a, b]) => x >= a - 1 && x <= a + 2 && y >= b - 1 && y <= b + 2 && (x === a || x === a + 1 || y === b || y === b + 1)) ? 'y' : '.')).join(''))), { soft: true }),
  'bluebells': one(['..uU........uU.', '.uUUU..uU..uUUU', '..NG..uUUU..NG.', '..G.uU.NG..G...', '..GuUUU.G..GuU.', 'uU.G.NG.G.G.UUU', 'UUUG..G.G.G..G.', '.G.EG.GEGGE.G..', '..GEEGEGEGEEG..', '...EEEEEEEEE...']),
  'small bird': many(1.2, [['.yyy...', 'yykyo..', 'yyyyy..', '.yYYyy.', '..YYyYY', '..o.o..'], ['.......', '.yyy...', 'yykyo..', '.yYYyy.', '..YYyYY', '..o.o..']]),
  'soap bubbles': many(2, [['..............uu....', '.............u~.u...', '....uu.......u..u...', '...u~.u.......uu....', '...u..u.............', '....uu....uuu.......', '.........u~..u......', '.........u...u......', '..uu.....u...u......', '.u~.u.....uuu.......', '.u..u...............', '..uu................'], ['....uu..............', '...u~.u......uu.....', '...u..u.....u~.u....', '....uu......u..u....', '.............uu.....', '..........uu........', '.........u~.u.......', '.........u..u.......', '...uu.....uu........', '..u~.u..............', '..u..u..............', '...uu...............']], { dx: 9, dy: -2 }),
  'kite': many(1.5, [0, 1].map((f) => { const o = f ? '.' : ''; return [`${o}....................r......`, `${o}...................rrr.....`, `${o}..................rrryy....`, `${o}.................rrryyyy...`, `${o}.................uuuWWWW...`, `${o}..................uuWWW....`, `${o}..................uuWWW....`, `${o}...................uWW.....`, `${o}...................uWW.....`, `${o}....................W.r....`, `${o}..................~...rr...`, `${o}.....................y.....`, `${o}................~.....yy...`, `...............~.......r...`, '..............~........rr..', '............~..............', '...........~...............', '..........~................', '.........~.................', '........~..................', '.......~...................', '......~....................', '.....~.....................', '....~......................', '...~.......................', '..~........................', '.~.........................', '~..........................']; }), { dx: 14, dy: 0 }),
  'small rainbow': one(Array.from({ length: 15 }, (_, y) => Array.from({ length: 30 }, (_, x) => 'royluv'[Math.floor((14.6 - Math.hypot(x - 14.5, y - 14.5)) / 1.1)] ?? '.').join('')), { soft: true }),
};
/** Same name, another picture for one activity. */
export const OTHERWISE: Record<string, string> = { 'fur_brush brush': 'fur brush', 'arcade_stool warm drink': 'mug of cocoa' };
/** Water from the can, while it is held low. */
export const DROPS: Thing = many(4, [["'..'", '....', "..'.", "'...", '....', ".'.'", '....'], ['....', "'.'.", '....', "...'", ".'..", '....', "'.'."]], { dx: 11, dy: 9 });
/** The skipping rope: over the head, then under the feet. */
export const ROPE: Thing = many(2, [
  ['.........!!!!!!!!!!!!.........', '......!!!............!!!......', '....!!..................!!....', '...!......................!...', '..!........................!..', '.!..........................!.', '.!..........................!.', '!............................!', '!............................!', '!............................!', '!............................!', ...Array<string>(20).fill('!............................!'), '.!..........................!.', '..!........................!..', '...!!....................!!...', '.....!!................!!.....', ...Array<string>(14).fill('.')],
  [...Array<string>(31).fill('.'), '.....!!................!!.....', '...!!....................!!...', '..!........................!..', '..!........................!..', '.!..........................!.', '.!..........................!.', '.!..........................!.', '.!..........................!.', '..!........................!..', '..!........................!..', '...!......................!...', '....!!..................!!....', '......!!!!..........!!!!......', '..........!!!!!!!!!!..........', '.', '.', '.', '.'],
]);

for (const [name, x] of Object.entries({
  telescope: { shade: 16 }, crates: { shade: 22 }, kettle: {}, 'watering can': { dx: 3, dy: 3 }, 'toy boat': { flat: true }, 'flower pot': {}, 'stump seat': {},
} satisfies Record<string, Omit<Thing, 'rows'>>)) THINGS[name] = { rows: [kit[name as keyof typeof kit].rows], ...x };
THINGS['basket of apples'] = { rows: [kit.apples.rows], dy: 2, big: true };
const KIT_OF: Record<string, keyof typeof kit> = { 'basket of apples': 'apples' };

export const thingKey = (act: string, at: string, what: string): string | null => {
  const other = OTHERWISE[`${act} ${what}`];
  if (other) return other;
  return `${at}:${what}` in THINGS ? `${at}:${what}` : what in THINGS ? what : null;
};

// ── to pixels ───────────────────────────────────────────────────────────

/** RGBA, all pictures side by side. */
export interface Drawing { data: Uint8Array; w: number; h: number; /** width of one picture */ one: number }

const rgb = (hex: string): number[] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
/** The line on a colour: darker, and a little cooler. The same strength as round the figures. */
const line = (c: number[]): number[] => { const k = 0.34 + 0.12 * ((c[0] + c[1] + c[2]) / 765); return [c[0] * k + 18, c[1] * k + 12, c[2] * k + 26].map(Math.round); };

/** `name`: for the colours of the kit, whose lines are already in it. */
export function drawThing(t: Thing, name = ''): Drawing {
  const own = (kit as Record<string, { pal: Record<string, string> }>)[KIT_OF[name] ?? name]?.pal, pal = own ?? PAINT, pad = own || t.soft ? 0 : 1;
  const inner = Math.max(...t.rows.flat().map((r) => r.length)), one = inner + pad * 2, h = Math.max(...t.rows.map((r) => r.length)) + pad * 2, w = one * t.rows.length, data = new Uint8Array(w * h * 4);
  t.rows.forEach((rows, f) => {
    const at = (x: number, y: number): string => rows[y]?.[x] ?? '.', put = (x: number, y: number, c: number[]): void => data.set([...c, 255], ((y + pad) * w + f * one + x + pad) * 4);
    for (let y = -pad; y < h - pad; y++) for (let x = -pad; x < one - pad; x++) {
      const c = at(x, y);
      if (c !== '.' && c !== ' ') { put(x, y, rgb(pal[c])); continue; }
      if (!pad) continue;
      const near = [at(x, y + 1), at(x + 1, y), at(x - 1, y), at(x, y - 1)].find((n) => n !== '.' && n !== ' ' && !BARE.includes(n));
      if (near) put(x, y, line(rgb(pal[near])));
    }
  });
  return { data, w, h, one };
}
