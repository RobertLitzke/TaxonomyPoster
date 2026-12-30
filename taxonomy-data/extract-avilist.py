#!/usr/bin/env python3
# extract-avilist.py - pull the family list out of the AviList workbook into the
# committed lookups the Node build reads, so the build stays offline and
# dep-free. Run once per AviList release (needs openpyxl):
#
#   python extract-avilist.py raw/AviList-v2025-extended.xlsx
#
# Writes:
#   lib/sources/avilist/families.json  every family in AviList's linear sequence,
#                                      with species and extinct counts (avilist source)
#   lib/sources/aos/family-names.json  family -> English name (aos source)

import json
import sys
from datetime import date
from pathlib import Path

import openpyxl

HERE = Path(__file__).parent
FAMILIES_OUT = HERE / 'lib' / 'sources' / 'avilist' / 'families.json'
NAMES_OUT = HERE / 'lib' / 'sources' / 'aos' / 'family-names.json'

# Families the AOS checklist uses that AviList does not recognise.
AOS_ONLY_FAMILY_NAMES = {
    'Icteriidae': 'Yellow-breasted Chat',
}


def read_families(path):
    sheet = openpyxl.load_workbook(path, read_only=True).worksheets[0]
    rows = sheet.iter_rows(values_only=True)
    col = {name: i for i, name in enumerate(next(rows))}

    families = {}
    for n, row in enumerate(rows, start=2):
        rank = row[col['Taxon_rank']]
        family = row[col['Family']]
        if rank == 'family':
            english = row[col['Family_English_name']]
            if not english:
                sys.exit(f'row {n}: family {family} has no English name')
            families[family] = {
                'order': row[col['Order']],
                'family': family,
                'english': english,
                'species': 0,
                'extinct': 0,
            }
        elif rank == 'species':
            if family not in families:
                sys.exit(f'row {n}: species row for {family} comes before that family\'s own row')
            families[family]['species'] += 1
            if row[col['Extinct_or_possibly_extinct']]:
                families[family]['extinct'] += 1
    return families


def write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    # newline='\n' keeps the committed files LF on every platform.
    with open(path, 'w', encoding='utf-8', newline='\n') as f:
        f.write(text)


def main(argv):
    if len(argv) != 2 or argv[1] in ('-h', '--help'):
        print('usage: python extract-avilist.py <AviList-extended.xlsx>', file=sys.stderr)
        return 2
    families = read_families(argv[1])

    lines = ',\n'.join('    ' + json.dumps(f, ensure_ascii=False) for f in families.values())
    write(FAMILIES_OUT,
          '{\n'
          f'  "source": {json.dumps(Path(argv[1]).name)},\n'
          f'  "extracted": "{date.today().isoformat()}",\n'
          f'  "families": [\n{lines}\n  ]\n'
          '}\n')

    names = {f['family']: f['english'] for f in families.values()}
    names.update(AOS_ONLY_FAMILY_NAMES)
    write(NAMES_OUT, json.dumps(dict(sorted(names.items())), indent=2, ensure_ascii=False) + '\n')

    print(f'Wrote {FAMILIES_OUT} ({len(families)} families)')
    print(f'Wrote {NAMES_OUT} ({len(names)} names)')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
