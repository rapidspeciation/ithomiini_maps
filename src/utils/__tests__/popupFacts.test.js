import { describe, expect, it } from 'vitest'
import { genomeFactLabel, photoCredit, placeLabel, subspeciesEpithet } from '../popupFacts'
import { formatRecordDate } from '../dateHelpers'
import { formatCountries } from '../clusterStats'

describe('popup facts', () => {
  it('names the country once, in English', () => {
    expect(placeLabel('Vila Jaraguá, São Paulo - SP, Brasil', 'Brazil')).toBe('Vila Jaraguá, São Paulo, Brazil')
    expect(placeLabel('Santa Ana, Bello, Antioquia, Colombia', 'Colombia')).toBe('Santa Ana, Bello, Antioquia, Colombia')
    expect(placeLabel('Tena, EC', 'Ecuador')).toBe('Tena, Ecuador')
    expect(placeLabel('Oaxaca, Mexique', 'Mexico')).toBe('Oaxaca, Mexico')
    expect(placeLabel('Roura, Guyane française', 'French Guiana')).toBe('Roura, French Guiana')
    // PA is Panama's code, but Pará in Brazil.
    expect(placeLabel('Belém, PA', 'Brazil')).toBe('Belém, PA, Brazil')
    expect(placeLabel('Pozo Cuyabeno', 'Unknown')).toBe('Pozo Cuyabeno')
    expect(placeLabel(null, 'Peru')).toBe('Peru')
    expect(placeLabel('', null)).toBe('')
  })

  it('credits only the photo that was checked', () => {
    const photo = id => ({ source: 'iNaturalist', image_url: `https://inaturalist-open-data.s3.amazonaws.com/photos/${id}/original.jpg` })
    expect(photoCredit(photo(527578638))).toBe('Photo: paularomano · CC0')
    expect(photoCredit(photo(527578639))).toBe('See iNaturalist for credit')
    expect(photoCredit({ source: 'iNaturalist', photographer: 'A. Person', photo_license: 'CC BY 4.0' })).toBe('Photo: A. Person · CC BY 4.0')
    expect(photoCredit({ source: 'GBIF (Other Institutions)', observation_url: 'https://www.gbif.org/occurrence/1' })).toBe('See GBIF for credit')
    expect(photoCredit({ source: 'Sanger Institute' })).toBeNull()
  })

  it('names a subspecies only when one is recorded', () => {
    expect(subspeciesEpithet('Mechanitis polymnia casabranca', 'Mechanitis polymnia')).toBe('casabranca')
    expect(subspeciesEpithet('casabranca', 'Mechanitis polymnia')).toBe('casabranca')
    for (const none of [null, 'No subspecies', 'Mechanitis polymnia']) expect(subspeciesEpithet(none, 'Mechanitis polymnia')).toBeNull()
  })

  it('words genome facts plainly', () => {
    expect(['≈284 Mbp', 'Chr 18', 'Chr ≈14', 'Chr 13–21', 'chromosome', '312 Mbp'].map(genomeFactLabel))
      .toEqual(['284 Mbp est.', '18 chromosomes', '14 chromosomes est.', '13–21 chromosomes', 'Chromosome assembly', '312 Mbp'])
  })

  it('writes dates for reading and leaves unknown forms alone', () => {
    expect(['2025-06-26T10:34', '2021-04-02T12:17:32Z', '18-Jan-22', '1954-02', '1938', '1997-11-07/1997-11-10', '1997-10-30/1997-11-02',
      '1997-12-30/1998-01-02', '2005-04/2005-05', '2009/2010', '2021-12-06T09:00/2021-12-06T14:30', 'spring 1920'].map(formatRecordDate))
      .toEqual(['26 Jun 2025', '2 Apr 2021', '18 Jan 2022', 'Feb 1954', '1938', '7–10 Nov 1997', '30 Oct – 2 Nov 1997',
        '30 Dec 1997 – 2 Jan 1998', 'Apr – May 2005', '2009 – 2010', '6 Dec 2021', 'spring 1920'])
  })

  it('names countries in full', () => {
    expect([['Brazil'], ['Brazil', 'Peru'], ['Brazil', 'Peru', 'Ecuador', 'Bolivia'], []].map(list => formatCountries(list)))
      .toEqual(['Brazil', 'Brazil, Peru', 'Brazil, Peru +2', null])
  })
})
