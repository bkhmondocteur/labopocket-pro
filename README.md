# LaboPocket Pro — PWA de Gestion d'Échantillons Médicaux

Progressive Web App (PWA) **Offline-First** destinée aux laboratoires pharmaceutiques et à leurs délégués médicaux/pharmaceutiques pour la gestion du stock d'échantillons médicaux et la traçabilité des remises aux professionnels de santé (Médecins, Pharmaciens, Dentistes).

## Fonctionnalités Clés

- **Tableau de bord temps réel** : boîtes en stock, remises du jour, alertes de stock faible et de péremption proche (< 3 mois), actions rapides.
- **Stock d'échantillons** : recherche instantanée, scan caméra EAN-13 / DataMatrix GS1 (`html5-qrcode`), codes couleur (vert / orange / rouge), entrées labo et retours périmés.
- **Annuaire des praticiens** : filtrage par profession et ville/lieu d'exercice, fiche détaillée avec cumuls et historique chronologique complet des remises.
- **Enregistrement de remise multi-produits** : panier avec contrôle bloquant du stock disponible et création rapide de praticien à la volée.
- **Rapports d'activité & Exports** : périodes *Journalier*, *Hebdomadaire (S1..S52)*, *Mensuel*, *Annuel*, *Personnalisé*, filtres croisés, export **PDF officiel A4** (`jsPDF` + `jspdf-autotable` avec logo et signature) et **Excel `.xlsx`** (`SheetJS`).
- **Offline-First & Cloud Sync** : stockage local persistant **IndexedDB**, Service Worker complet (`sw.js`) et synchronisation optionnelle vers **Firebase Auth + Cloud Firestore** (`laboratoires/{laboratoireId}/delegues/{delegueId}`).

## Déploiement GitHub Pages

L'application est prête pour un hébergement statique HTTPS sur GitHub Pages :
- `https://bkhmondocteur.github.io/labopocket-pro/`
