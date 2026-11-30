/* Dictionnaire de modération de Sigma Chat (français, anglais, espagnol, portugais, italien, allemand,
   turc, arabe et russe/polonais translittérés, très présents sur les chats francophones).

   Format : une entrée par mot ou expression, séparées par des virgules ou des retours à la ligne.
   - "mot*"  : tout mot qui COMMENCE par ce début (4 lettres minimum), ex. encul* = enculé, enculer, enculeur…
   - "deux mots" : expression (les mots doivent se suivre)
   - "=mot"  : mot exact, SANS le traitement des doubles lettres (utile quand le mot, une fois simplifié, deviendrait un
               mot courant : « nigger » → « niger », comme le pays)
   - Pas besoin d'accents, de majuscules ni de doubles lettres : le filtre les ignore.
     Il repère aussi c0nnard, c.o.n.n.a.r.d, connnnard, salope123…

   Niveaux (réglables dans Admin > Mots) :
     grave    = haine, racisme, homophobie, menaces, incitation au suicide   (souple + normal + strict)
     insulte  = insultes et injures                                           (normal + strict)
     vulgaire = grossièretés et insultes légères                              (strict seulement)
   Listes « _EDU » : bloquées dans les messages mais AUTORISÉES dans les séries de cartes, car elles peuvent
   être légitimes en cours (nazi en histoire, dyke en géologie, bitch en biologie, boche en histoire de 14-18…).
   Les mots du niveau « vulgaire » ne sont jamais appliqués aux séries de cartes.

   Mots volontairement ABSENTS (mots courants qui causeraient des faux positifs) : retard, douche, pédale, salopette,
   pd, tg, creve, chatte, mongol, putin, huy, hoe, cracker, coon, piss, boob, conne, depp…
   Pour bloquer ou autoriser un mot sans redéployer : Admin > Mots. */

const L = (s) => s.split(/[\n,]+/).map((x) => x.trim()).filter(Boolean);

const GRAVE = L(`
bougnoule, bougnoules, bicot, bicots, chinetoque, chinetoques, chintok, niakoue, niakoues, bamboula, bamboulas,
crouille, crouilles, espingouin, espingouins, polack, polacks, sidaique, sidaiques,
gouine, gouines, goudou, goudous, lopette, lopettes, fiotte, fiottes, tarlouze, tarlouzes, tarlouse, travelo, travelos,
mongolien, mongoliens, zamel, ibne, viado, viados, frocio, froci, flikker, schwuchtel, kanake, kanaken,
pidor, pidoras, pidar, pidaras,
kike, kikes, spic, spics, chink, chinks, gook, gooks, wetback, wetbacks, beaner, beaners, towelhead, towelheads,
raghead, ragheads, paki, pakis, =nigger, =nigga, =nigguh, =sandnigger, faggot, faggots, kys,
sale negre, sale noir, sale noire, sale arabe, sale juif, sale juive, sale blanc, sale blanche, sale chinois, sale chinoise,
sale asiatique, sale musulman, sale musulmane, sale francais, sale francaise, sale race, sous race, sous humain, sous humains,
sale pd, sale pede, espece de pd, petit pd, gros pd, ce pd,
white power, gas the jews, gazez les juifs, go back to your country, go back to africa,
retourne dans ton pays, retourne en afrique
`);

// Graves mais tolérés dans les séries (histoire, géologie, biologie, vocabulaire…)
const GRAVE_EDU = L(`
nazi, nazis, negre, negres, negresse, negresses, negro, negros, neger, boche, boches, youpin, youpins, youpine,
cafre, cafres, chleuh, chleuhs, pede, pedes, tapette, tapettes, dyke, dykes, honky, fag, fags,
tranny, trannies, retarded, untermensch, heil hitler, sieg heil,
mort aux juifs, mort aux arabes, mort aux noirs, mort aux blancs, mort aux francais, mort aux gays, mort aux homos,
mort aux pd, mort aux musulmans,
je vais te tuer, je te tue, je vais te buter, je te bute, je vais te crever, je te creve, je vais te fumer,
je vais te massacrer, je vais te defoncer, je vais te violer, je te viole, je sais ou tu habites, jsais ou tu habites,
on va te retrouver, je vais te retrouver, tu vas mourir, tu merites de mourir, tue toi, suicide toi, suicidez vous,
pends toi, va te pendre, va te tuer, va te suicider, jette toi sous un train, jette toi du pont, jette toi par la fenetre,
j espere que tu meurs, jespere que tu meurs, j espere que tu creves, jespere que tu creves,
kill yourself, kill your self, go kill yourself, go die, hope you die, i hope you die, neck yourself, end yourself,
unalive yourself, you should die, you deserve to die, i will kill you, ill kill you, im going to kill you,
i will find you, i know where you live, i will rape you
`);

const INSULTE = L(`
connard, connards, connasse, connasses, salope, salopes, salopard, salopards, saloperie, saloperies,
pute, putes, putasse, putasses, pouffiasse, poufiasse, pouffiasses, garce, garces, catin, catins, tchoin, tchoins,
enfoire, enfoires, salaud, salauds, salaude, crevure, crevures, raclure, raclures, attarde, attardes, attardee,
fdp, ntm, nsm, ftg, vtff, tamere, tagueule, encul*, niqu*,
fils de pute, fille de pute, fils de chien, sale pute, sale chienne, sale chien, face de pute, ta gueule, ferme ta gueule,
ferme la gueule, ta mere la pute, va te faire foutre, va te faire enculer, suce moi, gros porc, gros lard, grosse vache,
grosse truie, grosse baleine, gros tas, espece de salope, espece de connard, espece d enfoire, pauvre merde,
asshole, assholes, arsehole, dickhead, dickheads, cunt, cunts, whore, whores, slut, sluts, skank, skanks,
motherfucker, motherfuckers, mofo, fucker, fuckers, shithead, shitheads, dumbass, dipshit, douchebag, douchebags,
twat, twats, wanker, wankers, bellend, scumbag, scumbags,
son of a bitch, fuck you, fuck off, fuck u, piece of shit, suck my dick, eat shit,
puta, putas, puto, putos, hijueputa, hijoputa, hijo de puta, hija de puta, hijos de puta, la puta madre, hdp,
cabron, cabrones, cabrona, pendejo, pendeja, pendejos, maricon, maricones, gilipollas, culero,
chinga tu madre, vete a la mierda,
filho da puta, puta que pariu, vai tomar no cu, vai se foder, foda se, arrombado, cuzao,
vaffanculo, va fan culo, stronzo, stronza, stronzi, puttana, puttane, troia, troie, coglione, coglioni,
arschloch, fotze, fotzen, hurensohn, hurensoehne, wichser, nutte, nutten, schlampe, schlampen, spast, spasti,
fick dich, verpiss dich, halt die fresse,
orospu, orospu cocugu, siktir, siktir git, amk, amina koyayim, amina koyim, yarrak, pezevenk,
zebi, zebbi, nikmok, nikomok, nik mok, nik omok, nik ta mere, nik oummak, nik ommak, kahba, qahba, kehba,
sharmouta, charmouta, charmoute, sharmota, sharmuta, kelb, ibn el kalb, ibn el kelb, ibn l kelb, ya kelb, ya kalb,
khanzir, khinzir, kosomak, kos omak, kos ommak, kos okhtak,
blyat, blyad, cyka, cyka blyat, suka, suka blyat, nahui, nakhui, na hui, khuy, mudak, pizdec, pizda, huilo, zalupa,
ebat, yebat, ebany,
kurwa, kurwy, chuj, chuje, jebany, jebana, jebac, pierdol*, spierdalaj,
klootzak, klootzakken, hoer, hoeren
`);

// Insultes tolérées dans les séries (« enflure » en médecine, « bâtard » en boulangerie, « bitch » en biologie…)
const INSULTE_EDU = L(`
pedo, pedos, pedoph*, pedocrimin*, violeur, violeurs, batard, batarde, batards, batardes, enflure, enflures,
charogne, charognes, vermine, bitch, bitches, bastard, bastards, prick, pricks, zorra, zorras, gogol, gogols
`);

const VULGAIRE = L(`
merd*, putain, putains, ptn, bordel, chier, chie, chies, chiant*, chiasse, foutr*, couille, couilles, couillon, couillons,
bite, bites, zob, zobi, zgeg, cul, culs, branl*, nichon, nichons, burne, burnes, foufoune, foufounes,
bouffon, bouffons, bouffonne, bouffonnes, debile, debiles, cretin, cretins, cretine, cretines, imbecile, imbeciles,
abruti, abrutis, abrutie, abruties, idiot, idiots, idiote, idiotes, andouille, andouilles,
crapule, crapules, degueulasse, degueulasses, degueu,
ta race, sale con, pauvre con, gros con, espece de con, tete de con, tete de noeud, nul a chier, va chier, va te faire voir,
fuck, fucks, fucking, fucked, fuckin, fck, fuk, fuq, shit, shits, shitty, bullshit, bull shit, crap, crappy,
dick, dicks, cock, cocks, pussy, pussies, cum, jizz, tits, titty, titties, arse, stfu, gtfo, jerkoff,
mierda, joder, jodete, verga, carajo, caralho, porra, buceta, foder, fodido, merda,
cazzo, cazzi, minchia, scheisse, scheiss, ficken, trottel, gerizekali, cipa
`);

module.exports = { GRAVE, GRAVE_EDU, INSULTE, INSULTE_EDU, VULGAIRE };
