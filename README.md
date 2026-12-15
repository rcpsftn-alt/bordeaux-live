# Bordeaux Live

Carte en direct du réseau TBM (Bordeaux Métropole) : trams A–F, bus, BAT³, prochains passages, info trafic, stations V³.

Bouton **3D** : carte inclinée, bâtiments en relief, véhicules en volume. Double-clic sur un véhicule (ou bouton « Vue embarquée ») pour le suivre caméra dans son sens de marche ; glisser la carte pour quitter.

**Itinéraire** : calcul local (algorithme RAPTOR) sur les horaires théoriques TBM des 14 prochains jours, avec les retards temps réel quand ils sont connus. Départ/arrivée depuis la recherche, « Ma position », une fiche station ou un clic droit sur la carte.

**Favoris** (stockés dans le navigateur) : lignes (véhicules en service, perturbations), stations (prochains passages) et trajets enregistrés.

Site 100 % statique : le navigateur interroge directement les flux open data de Bordeaux Métropole (CORS ouvert, clé publique open data).

| Donnée | Source |
|---|---|
| Positions des véhicules | GTFS-RT `vehicles` (rafraîchi toutes les 10 s) |
| Prochains passages | GTFS-RT `realtime` (trip updates, à l'ouverture d'une station) |
| Info trafic | GTFS-RT `alerts` |
| Vélos V³ | GBFS v3 `station_information` / `station_status` |
| Lignes, tracés, arrêts | GTFS statique → `data/network.json` |
| Horaires (itinéraires) | GTFS statique → `data/timetable.json` (14 jours) |
| Fond de carte | CARTO Dark Matter / Positron (OpenStreetMap) |
| Bâtiments 3D | OpenFreeMap (tuiles OpenMapTiles, hauteurs OSM) |

## Lancer en local

```bash
python3 -m http.server 8765
```

Puis ouvrir http://localhost:8765.

## Mettre à jour le réseau (lignes, tracés, arrêts)

À relancer quand TBM change ses lignes (nouvelle saison, nouvelle ligne…) :

```bash
python3 tools/build_network.py
python3 tools/build_timetable.py
python3 tools/build_regional.py gtfs_regional.zip   # cars régionaux de Gironde (471, 472…), optionnel
```

Les cars régionaux (GTFS « Réseau interurbain - Gironde (33) » sur transport.data.gouv.fr) sont ajoutés autour de la métropole : l'itinéraire peut finir à Tresses, Créon, Branne… Horaires théoriques uniquement, et attention : au-delà de la métropole il faut un billet Cars Régionaux.

Les horaires ne couvrent que les 14 jours qui suivent leur génération. Sur GitHub, la tâche `.github/workflows/data.yml` les régénère et republie le site chaque nuit (lançable aussi à la main depuis l’onglet Actions).

## Déployer

Copier le dossier tel quel sur n'importe quel hébergeur statique (Netlify, Vercel, GitHub Pages, Cloudflare Pages).

Projet non officiel, sans lien avec TBM ou Keolis.
