# LOQUIVOX — candidate de validation

[PR #108 et contrôles du dernier commit](https://github.com/Credia-INc/cp-app/pull/108/checks). Aucun déploiement. Les objectifs du 22 décembre 2026 (stabilisation) et du 31 décembre (commercialisation) restent conditionnés aux essais réels.

## Traçabilité

Base main 2fc01da. Les quatre têtes GitHub sont des ancêtres de la candidate.

| Commit | Apport |
| --- | --- |
| f5e6927 | Correctifs initiaux, 116 tests dont 95 cas de copie du texte source (5 phrases × 19 langues) |
| 01efcf0 | #96 (3036939), locales SSML et reprise Remote |
| cc68b23 | #105 (bbd99c3), cible obligatoire et détection des copies |
| 614bcd9 | #107 (3b5da9a), coupure du son |
| 022d9b7 | #106 (8806535), routage Two-Way. [CI réussie](https://github.com/Credia-INc/cp-app/actions/runs/50493681623), 272 tests locaux |
| 77dbb52 | Deux régressions reproduites puis corrigées. Le micro attend la fin du repli vocal. [CI réussie](https://github.com/Credia-INc/cp-app/actions/runs/50493838829), 274 tests locaux |
| da42c6a | Résultats intermédiaires tardifs, langues inconnues, anciens sockets et état du micro Remote, 278 tests locaux |

## Preuves et limites

- Exécuter `node --test tests/*.test.cjs` depuis cp-app. 278 réussites, aucun échec ni test ignoré. Les tests de routage Two-Way couvrent le créole dans les deux sens avec 19 langues sur les côtés A et B. Les contrôles de voix vérifient notamment la locale mandarine et le refus de substituer une autre langue. Les fournisseurs sont simulés.
- Chromium avec micro synthétique et réponses simulées, relais local réel pour Remote. Two-Way et Remote créole ↔ français. Conference créole vers anglais, français, espagnol, russe, mandarin et arabe, et français vers créole. Réunion et ambiance vers le français. Contrôle du statut hors ligne puis en ligne. Ces essais ne mesurent ni l'intelligibilité ni la fidélité des traductions.
- Dans cp-server cc8e1ec, lancer `PORT=18800 node server.js`. Dans cp-app avec le module ws installé, lancer `node tests/relay-latency.cjs`. Deux clients locaux, 100/100 messages synthétiques alternés, médiane 0,256 ms, p95 0,502 ms, p99 0,594 ms. Mesure du transport local seul.

## Avant autorisation de production

### Détection par tour

Cocher « Auto-detect speech » avant de démarrer le micro. Toucher à nouveau pour envoyer ou attendre 10 secondes. En Two-Way, choisir deux langues différentes. Le résultat détermine le sens et le côté du locuteur. Une troisième langue est refusée. En Remote et Conference, la langue détectée accompagne le message, avec six cibles distinctes au maximum. Une seule langue est traitée par enregistrement.

Option désactivée par défaut. L’audio est envoyé à Whisper via /api/ht-asr?detect=1 avec la clé serveur OPENAI_API_KEY existante. Transcription et identification utilisent une seule requête. La reconnaissance et les traductions peuvent être facturées en utilisation réelle. Si la détection manque, revenir au mode manuel. Aucun repli automatique vers le moteur monolingue.

302 tests locaux réussis après ajout de la détection. Les 20 langues sont couvertes par des réponses simulées, dont le créole et le chinois (cible zh-Hans). Chromium avec micro et services simulés, relais local réel en Remote, profil anglais et message détecté en créole. Vérifier sur de vrais enregistrements les confusions français/créole, le mandarin, les tours courts et les accents. La langue détectée ne garantit ni le dialecte ni l’identité du locuteur.

Claude vérifie Remote et les interruptions. ChatGPT contre-vérifie les voix et les traductions. Consigner sur #108 les appareils, réseaux, version et résultats. Sur deux appareils dont Safari iPhone et deux réseaux, tester les trois modes, chaque paire créole dans les deux sens, accents, chiffres et noms propres avec des locuteurs compétents. Vérifier à l'écoute le mandarin, le silence si la voix manque, les changements de langue, la coupure pendant la lecture, la reconnexion et l'absence de reprises tardives. Relever médiane et p95 de fin de parole à premier son. Suspendre la publication si une langue est substituée, si le micro reste bloqué ou si des paroles sont perdues. Christopher décide du déploiement après validation.

## Restauration

Avant fusion, retirer la candidate de la validation suffit. Avant toute livraison, archiver le dernier artefact validé et son SHA. En cas de régression, Christopher rétablit cet artefact avec une nouvelle clé de cache du service worker distincte de loquivox-v5 et des clés précédentes. Recharger après activation, vérifier la version, les trois modes et le démarrage hors ligne sans supprimer les données utilisateur. Sur une branche de restauration issue de main, annuler le commit de livraison avec git revert (option -m 1 uniquement pour une fusion dont le premier parent est main), relancer la suite et soumettre une PR. Aucun retour arrière serveur requis pour ce lot.
